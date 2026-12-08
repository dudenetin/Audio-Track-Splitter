// Sample-accurate Web Audio multi-track player engine supporting dynamic stems (4 or 6 + noise),
// Adobe-style Studio Voice Enhancement on vocals, and synchronized MIDI Tune synthesis.

export class StemPlayerEngine {
  constructor({ onTimeUpdate, onEnded, onLevels } = {}) {
    this.ctx = null;
    this.masterGain = null;
    this.masterAnalyser = null;

    this.stems = {}; // key -> { buffer, gainNode, pannerNode, analyserNode, sourceNode, voiceFx }
    this.stemStates = {};
    this.studioVoiceEnabled = true;

    // Synchronized MIDI Tune channel
    this.midiNotes = [];
    this.midiState = { volume: 0.75, muted: true, solo: false };
    this.midiTone = 'bell'; // 'bell' | 'musicbox' | 'rhodes' | 'sine' | 'chiptune'
    this.midiGain = null;
    this.midiAnalyser = null;
    this._activeOscillators = [];

    this.masterVolume = 1.0;
    this.playbackRate = 1.0;
    this.duration = 0;
    this.isPlaying = false;
    this.offset = 0;
    this.startedAtCtxTime = 0;
    this.loopEnabled = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.rafId = null;

    this.onTimeUpdate = onTimeUpdate;
    this.onEnded = onEnded;
    this.onLevels = onLevels;
    this._levelBuf = new Float32Array(256);
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.masterGain.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.ctx.destination);

      this.midiGain = this.ctx.createGain();
      this.midiAnalyser = this.ctx.createAnalyser();
      this.midiAnalyser.fftSize = 256;
      this.midiGain.connect(this.midiAnalyser);
      this.midiAnalyser.connect(this.masterGain);
    }
    return this.ctx;
  }

  _buildVocalFxChain(ctx) {
    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 78;

    const warmth = ctx.createBiquadFilter();
    warmth.type = 'lowshelf';
    warmth.frequency.value = 195;
    warmth.gain.value = 2.4;

    const demud = ctx.createBiquadFilter();
    demud.type = 'peaking';
    demud.frequency.value = 380;
    demud.Q.value = 1.1;
    demud.gain.value = -2.6;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3800;
    presence.Q.value = 1.0;
    presence.gain.value = 3.4;

    const air = ctx.createBiquadFilter();
    air.type = 'highshelf';
    air.frequency.value = 10500;
    air.gain.value = 2.2;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -19;
    comp.knee.value = 12;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.004;
    comp.release.value = 0.14;

    hpf.connect(warmth);
    warmth.connect(demud);
    demud.connect(presence);
    presence.connect(air);
    air.connect(comp);

    return { input: hpf, output: comp, warmth, demud, presence, air, comp };
  }

  loadStems(stemBuffers) {
    this.stop(true);
    const ctx = this.ensureContext();
    this.stems = {};
    let maxDur = 0;

    for (const [key, buffer] of Object.entries(stemBuffers)) {
      if (!buffer) continue;
      maxDur = Math.max(maxDur, buffer.duration);
      const gainNode = ctx.createGain();
      const pannerNode = ctx.createStereoPanner();
      const analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 256;

      let voiceFx = null;
      if (key === 'vocals') {
        voiceFx = this._buildVocalFxChain(ctx);
        voiceFx.output.connect(gainNode);
      }

      gainNode.connect(pannerNode);
      pannerNode.connect(analyserNode);
      analyserNode.connect(this.masterGain);

      this.stems[key] = {
        buffer,
        gainNode,
        pannerNode,
        analyserNode,
        sourceNode: null,
        voiceFx,
      };
    }

    this.duration = maxDur;
    this.offset = 0;
    this.loopStart = 0;
    this.loopEnd = maxDur;
    this.applyStates();
    this._applyStudioVoiceSettings();
    this.onTimeUpdate?.(0);
  }

  setStudioVoice(enabled) {
    this.studioVoiceEnabled = Boolean(enabled);
    this._applyStudioVoiceSettings();
  }

  _applyStudioVoiceSettings() {
    const vocal = this.stems.vocals;
    if (!vocal?.voiceFx || !this.ctx) return;
    const fx = vocal.voiceFx;
    const now = this.ctx.currentTime;
    const on = this.studioVoiceEnabled;
    fx.warmth.gain.setTargetAtTime(on ? 2.4 : 0, now, 0.02);
    fx.demud.gain.setTargetAtTime(on ? -2.6 : 0, now, 0.02);
    fx.presence.gain.setTargetAtTime(on ? 3.4 : 0, now, 0.02);
    fx.air.gain.setTargetAtTime(on ? 2.2 : 0, now, 0.02);
    fx.comp.ratio.setTargetAtTime(on ? 3.2 : 1, now, 0.02);
  }

  setStemStates(newStates) {
    this.stemStates = newStates;
    this.applyStates();
  }

  setMidiTrack(notes, state, tone) {
    if (notes !== undefined) this.midiNotes = notes || [];
    if (state !== undefined) this.midiState = state;
    if (tone !== undefined) this.midiTone = tone;
    this.applyStates();
    if (this.isPlaying && (notes !== undefined || tone !== undefined)) {
      this.seek(this.getCurrentTime());
    }
  }

  setMasterVolume(val) {
    this.masterVolume = val;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(val, this.ctx.currentTime, 0.015);
    }
  }

  setPlaybackRate(rate) {
    const clamped = Math.max(0.5, Math.min(2.0, rate));
    if (this.isPlaying) {
      const current = this.getCurrentTime();
      this.playbackRate = clamped;
      this.seek(current);
    } else {
      this.playbackRate = clamped;
    }
  }

  setLoop(enabled, start = 0, end = this.duration) {
    this.loopEnabled = enabled;
    this.loopStart = Math.max(0, start);
    this.loopEnd = Math.min(this.duration, Math.max(this.loopStart + 0.25, end));
  }

  applyStates() {
    if (!this.ctx) return;
    const keys = Object.keys(this.stems);
    const anyAudioSolo = keys.some((k) => this.stemStates[k]?.solo);
    const anySolo = anyAudioSolo || Boolean(this.midiState?.solo);
    const now = this.ctx.currentTime;

    for (const key of keys) {
      const node = this.stems[key];
      const st = this.stemStates[key] || { volume: 1, muted: false, solo: false, pan: 0 };
      const audible = anySolo ? st.solo && !st.muted : !st.muted;
      const targetGain = audible ? st.volume : 0;
      node.gainNode.gain.setTargetAtTime(targetGain, now, 0.015);
      node.pannerNode.pan.setTargetAtTime(st.pan ?? 0, now, 0.015);
    }

    if (this.midiGain) {
      const midiAudible = anySolo ? this.midiState.solo && !this.midiState.muted : !this.midiState.muted;
      const targetMidiGain = midiAudible ? this.midiState.volume ?? 0.75 : 0;
      this.midiGain.gain.setTargetAtTime(targetMidiGain, now, 0.015);
    }
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.offset;
    const elapsed = (this.ctx.currentTime - this.startedAtCtxTime) * this.playbackRate;
    return Math.min(this.duration, Math.max(0, this.offset + elapsed));
  }

  _scheduleMidiNotes(ctx, startAtCtxTime, songOffset) {
    this._stopMidiOscillators();
    if (!this.midiNotes || this.midiNotes.length === 0 || !this.midiGain) return;

    const rate = this.playbackRate;
    const tone = this.midiTone;

    for (const note of this.midiNotes) {
      if (note.endTime <= songOffset) continue;
      const relStart = Math.max(0, (note.startTime - songOffset) / rate);
      const relEnd = Math.max(relStart + 0.04, (note.endTime - songOffset) / rate);
      const t0 = startAtCtxTime + relStart;
      const t1 = startAtCtxTime + relEnd;

      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      const velGain = ((note.velocity || 90) / 127) * 0.24;

      if (tone === 'chiptune') {
        osc.type = 'square';
        osc.frequency.setValueAtTime(note.freq, t0);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(velGain * 0.5, t0 + 0.01);
        env.gain.setValueAtTime(velGain * 0.45, Math.max(t0 + 0.02, t1 - 0.02));
        env.gain.exponentialRampToValueAtTime(0.0001, t1);
      } else if (tone === 'musicbox' || tone === 'bell') {
        osc.type = tone === 'bell' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(note.freq, t0);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(velGain * 1.1, t0 + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, Math.min(t1 + 0.18, t0 + 0.85));
      } else if (tone === 'rhodes') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(note.freq, t0);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(velGain * 0.9, t0 + 0.015);
        env.gain.exponentialRampToValueAtTime(velGain * 0.35, Math.max(t0 + 0.04, t1));
        env.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.08);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, t0);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(velGain, t0 + 0.015);
        env.gain.setValueAtTime(velGain * 0.85, Math.max(t0 + 0.02, t1 - 0.02));
        env.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.04);
      }

      osc.connect(env);
      env.connect(this.midiGain);
      osc.start(t0);
      osc.stop(t1 + 0.22);
      this._activeOscillators.push({ osc, env });
    }
  }

  _stopMidiOscillators() {
    for (const item of this._activeOscillators) {
      try {
        item.osc.stop();
        item.osc.disconnect();
        item.env.disconnect();
      } catch {
        // already ended
      }
    }
    this._activeOscillators = [];
  }

  async play(startOffset = this.offset) {
    const keys = Object.keys(this.stems);
    if (keys.length === 0) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    this._stopSourcesOnly();
    const safeOffset = Math.max(0, Math.min(this.duration - 0.01, startOffset));
    const startAt = ctx.currentTime + 0.02;

    for (const key of keys) {
      const stem = this.stems[key];
      const src = ctx.createBufferSource();
      src.buffer = stem.buffer;
      src.playbackRate.value = this.playbackRate;
      if (key === 'vocals' && stem.voiceFx) {
        src.connect(stem.voiceFx.input);
      } else {
        src.connect(stem.gainNode);
      }
      src.start(startAt, safeOffset);
      stem.sourceNode = src;
    }

    this._scheduleMidiNotes(ctx, startAt, safeOffset);

    this.offset = safeOffset;
    this.startedAtCtxTime = startAt;
    this.isPlaying = true;
    this._startLoopTick();
  }

  pause() {
    if (!this.isPlaying) return;
    this.offset = this.getCurrentTime();
    this._stopSourcesOnly();
    this.isPlaying = false;
    this._stopLoopTick();
    this.onTimeUpdate?.(this.offset);
    this._emitZeroLevels();
  }

  stop(resetOffset = true) {
    this._stopSourcesOnly();
    this.isPlaying = false;
    if (resetOffset) this.offset = 0;
    this._stopLoopTick();
    this.onTimeUpdate?.(this.offset);
    this._emitZeroLevels();
  }

  seek(targetTime) {
    const clamped = Math.max(0, Math.min(this.duration, targetTime));
    if (this.isPlaying) {
      this.play(clamped);
    } else {
      this.offset = clamped;
      this.onTimeUpdate?.(clamped);
    }
  }

  _stopSourcesOnly() {
    for (const stem of Object.values(this.stems)) {
      if (stem.sourceNode) {
        try {
          stem.sourceNode.onended = null;
          stem.sourceNode.stop();
          stem.sourceNode.disconnect();
        } catch {
          // already stopped
        }
        stem.sourceNode = null;
      }
    }
    this._stopMidiOscillators();
  }

  _startLoopTick() {
    this._stopLoopTick();
    const tick = () => {
      if (!this.isPlaying) return;
      const nowTime = this.getCurrentTime();

      if (this.loopEnabled && this.loopEnd > this.loopStart + 0.1 && nowTime >= this.loopEnd) {
        this.play(this.loopStart);
        return;
      }

      if (nowTime >= this.duration - 0.02) {
        if (this.loopEnabled) {
          this.play(this.loopStart);
        } else {
          this.stop(true);
          this.onEnded?.();
        }
        return;
      }

      this.onTimeUpdate?.(nowTime);
      this._emitLevels();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _stopLoopTick() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _emitLevels() {
    if (!this.onLevels) return;
    const levels = {};
    for (const [key, stem] of Object.entries(this.stems)) {
      stem.analyserNode.getFloatTimeDomainData(this._levelBuf);
      let peak = 0;
      for (let i = 0; i < this._levelBuf.length; i += 2) {
        const a = Math.abs(this._levelBuf[i]);
        if (a > peak) peak = a;
      }
      levels[key] = Math.min(1, peak * 1.45);
    }
    if (this.midiAnalyser) {
      this.midiAnalyser.getFloatTimeDomainData(this._levelBuf);
      let peak = 0;
      for (let i = 0; i < this._levelBuf.length; i += 2) {
        const a = Math.abs(this._levelBuf[i]);
        if (a > peak) peak = a;
      }
      levels.midi = Math.min(1, peak * 1.6);
    }
    this.onLevels(levels);
  }

  _emitZeroLevels() {
    const zeros = { midi: 0 };
    for (const key of Object.keys(this.stems)) zeros[key] = 0;
    this.onLevels?.(zeros);
  }

  dispose() {
    this.stop(true);
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
