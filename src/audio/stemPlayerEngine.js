// Sample-accurate Web Audio multi-track player engine for 4 stems (vocals, drums, bass, other)

export class StemPlayerEngine {
  constructor({ onTimeUpdate, onEnded, onLevels } = {}) {
    this.ctx = null;
    this.masterGain = null;
    this.masterAnalyser = null;
    this.stems = {}; // key -> { buffer, gainNode, pannerNode, analyserNode, sourceNode }
    this.stemStates = {
      vocals: { volume: 1, muted: false, solo: false, pan: 0 },
      drums: { volume: 1, muted: false, solo: false, pan: 0 },
      bass: { volume: 1, muted: false, solo: false, pan: 0 },
      other: { volume: 1, muted: false, solo: false, pan: 0 },
    };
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
    }
    return this.ctx;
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

      gainNode.connect(pannerNode);
      pannerNode.connect(analyserNode);
      analyserNode.connect(this.masterGain);

      this.stems[key] = {
        buffer,
        gainNode,
        pannerNode,
        analyserNode,
        sourceNode: null,
      };
    }

    this.duration = maxDur;
    this.offset = 0;
    this.loopStart = 0;
    this.loopEnd = maxDur;
    this.applyStates();
    this.onTimeUpdate?.(0);
  }

  setStemStates(newStates) {
    this.stemStates = newStates;
    this.applyStates();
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
    const anySolo = keys.some((k) => this.stemStates[k]?.solo);
    const now = this.ctx.currentTime;

    for (const key of keys) {
      const node = this.stems[key];
      const st = this.stemStates[key] || { volume: 1, muted: false, solo: false, pan: 0 };
      const audible = anySolo ? st.solo && !st.muted : !st.muted;
      const targetGain = audible ? st.volume : 0;
      node.gainNode.gain.setTargetAtTime(targetGain, now, 0.015);
      node.pannerNode.pan.setTargetAtTime(st.pan ?? 0, now, 0.015);
    }
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.offset;
    const elapsed = (this.ctx.currentTime - this.startedAtCtxTime) * this.playbackRate;
    return Math.min(this.duration, Math.max(0, this.offset + elapsed));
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
      src.connect(stem.gainNode);
      src.start(startAt, safeOffset);
      stem.sourceNode = src;
    }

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
    this.onLevels(levels);
  }

  _emitZeroLevels() {
    this.onLevels?.({ vocals: 0, drums: 0, bass: 0, other: 0 });
  }

  dispose() {
    this.stop(true);
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
