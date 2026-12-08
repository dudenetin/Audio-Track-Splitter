// Extracts quantized MIDI note events from audible/selected stem AudioBuffers using YIN-style pitch detection,
// detects musical key/scale, generates AI-style Inspiration Tune variations, and encodes Standard MIDI (.mid) files.

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];

export function midiToNoteName(midi) {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Fast YIN-inspired pitch estimator on a mono frame
function detectPitchYIN(samples, start, frameSize, sampleRate) {
  const half = Math.floor(frameSize / 2);
  let rmsSq = 0;
  for (let i = 0; i < frameSize; i++) {
    const v = samples[start + i] || 0;
    rmsSq += v * v;
  }
  const rms = Math.sqrt(rmsSq / frameSize);
  if (rms < 0.012) return null;

  const minTau = Math.max(8, Math.floor(sampleRate / 1100)); // ~1100 Hz max
  const maxTau = Math.min(half - 2, Math.floor(sampleRate / 70)); // ~70 Hz min
  if (maxTau <= minTau) return null;

  const diff = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const d = (samples[start + j] || 0) - (samples[start + j + tau] || 0);
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  const threshold = 0.22;
  let bestTau = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    // Fallback to global min if clear enough
    let minVal = 1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
    if (minVal > 0.36) return null;
  }

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  const freq = sampleRate / refinedTau;
  if (!Number.isFinite(freq) || freq < 65 || freq > 1200) return null;
  return { freq, rms };
}

export function detectMusicalKey(notes = []) {
  if (!notes.length) return { root: 0, mode: 'major', label: 'C Major', scaleSet: new Set(MAJOR_INTERVALS) };

  const pcWeights = new Float32Array(12);
  for (const n of notes) {
    const dur = Math.max(0.05, (n.endTime || n.startTime + 0.2) - n.startTime);
    pcWeights[((n.midi % 12) + 12) % 12] += dur;
  }

  let bestScore = -1;
  let bestRoot = 0;
  let bestMode = 'major';

  for (let root = 0; root < 12; root++) {
    for (const [mode, intervals] of [
      ['major', MAJOR_INTERVALS],
      ['minor', MINOR_INTERVALS],
    ]) {
      let score = 0;
      for (const iv of intervals) {
        score += pcWeights[(root + iv) % 12];
      }
      // Slight preference to tonic & fifth weights
      score += pcWeights[root] * 0.35 + pcWeights[(root + 7) % 12] * 0.2;
      if (score > bestScore) {
        bestScore = score;
        bestRoot = root;
        bestMode = mode;
      }
    }
  }

  const intervals = bestMode === 'major' ? MAJOR_INTERVALS : MINOR_INTERVALS;
  const scaleSet = new Set(intervals.map((iv) => (bestRoot + iv) % 12));
  return {
    root: bestRoot,
    mode: bestMode,
    label: `${NOTE_NAMES[bestRoot]} ${bestMode === 'major' ? 'Major' : 'Minor'}`,
    scaleSet,
    intervals,
  };
}

export function extractMidiFromSelection(stemBuffers, stemStates) {
  const keys = Object.keys(stemBuffers).filter((k) => stemBuffers[k] && k !== 'noise');
  if (keys.length === 0) return { notes: [], keyInfo: detectMusicalKey([]) };

  const ref = stemBuffers[keys[0]];
  const sampleRate = ref.sampleRate;
  const length = ref.length;

  const anySolo = Object.keys(stemBuffers).some((k) => stemStates[k]?.solo);
  const mono = new Float32Array(length);
  let activeCount = 0;

  for (const key of keys) {
    const st = stemStates[key] || { volume: 1, muted: false, solo: false };
    const audible = anySolo ? st.solo && !st.muted : !st.muted;
    if (!audible || st.volume <= 0.01) continue;
    activeCount++;
    const buf = stemBuffers[key];
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const g = st.volume * 0.5;
    for (let i = 0; i < length; i++) {
      mono[i] += (ch0[i] + ch1[i]) * g;
    }
  }

  // Fallback to vocals or full mix if user muted everything
  if (activeCount === 0) {
    const fallbackBuf = stemBuffers.vocals || ref;
    const ch0 = fallbackBuf.getChannelData(0);
    for (let i = 0; i < length; i++) mono[i] = ch0[i];
  }

  const frameSize = Math.floor(sampleRate * 0.045); // 45 ms
  const hopSize = Math.floor(sampleRate * 0.025); // 25 ms
  const rawFrames = [];

  for (let start = 0; start + frameSize < length; start += hopSize) {
    const res = detectPitchYIN(mono, start, frameSize, sampleRate);
    const time = start / sampleRate;
    if (res) {
      const midi = Math.max(36, Math.min(88, Math.round(69 + 12 * Math.log2(res.freq / 440))));
      rawFrames.push({ time, midi, rms: res.rms });
    } else {
      rawFrames.push({ time, midi: null, rms: 0 });
    }
  }

  // Median smooth single-frame octave jumps / glitches
  for (let i = 1; i < rawFrames.length - 1; i++) {
    const prev = rawFrames[i - 1].midi;
    const curr = rawFrames[i].midi;
    const next = rawFrames[i + 1].midi;
    if (prev !== null && next !== null && prev === next && curr !== prev) {
      rawFrames[i].midi = prev;
    }
  }

  // Group consecutive matching MIDI notes
  const notes = [];
  let active = null;
  const frameDur = hopSize / sampleRate;

  for (const frame of rawFrames) {
    if (frame.midi !== null) {
      if (active && active.midi === frame.midi) {
        active.endTime = frame.time + frameDur;
        active.peakRms = Math.max(active.peakRms, frame.rms);
      } else {
        if (active && active.endTime - active.startTime >= 0.075) {
          notes.push(active);
        }
        active = {
          id: `note-${notes.length}-${Math.round(frame.time * 1000)}`,
          midi: frame.midi,
          noteName: midiToNoteName(frame.midi),
          freq: midiToFreq(frame.midi),
          startTime: Number(frame.time.toFixed(3)),
          endTime: Number((frame.time + frameDur).toFixed(3)),
          peakRms: frame.rms,
          velocity: Math.min(127, Math.max(48, Math.round(frame.rms * 380))),
        };
      }
    } else if (active) {
      if (active.endTime - active.startTime >= 0.075) {
        notes.push(active);
      }
      active = null;
    }
  }
  if (active && active.endTime - active.startTime >= 0.075) {
    notes.push(active);
  }

  const keyInfo = detectMusicalKey(notes);
  return { notes, keyInfo };
}

// Creates a fresh scale-locked Inspiration Tune / Counter-Melody motif based on extracted notes & key
export function generateInspirationTune(baseNotes = [], duration = 20) {
  const keyInfo = detectMusicalKey(baseNotes);
  const scaleMidi = [];
  for (let oct = 4; oct <= 5; oct++) {
    for (const iv of keyInfo.intervals) {
      scaleMidi.push(oct * 12 + keyInfo.root + iv);
    }
  }

  const snapToScale = (midiTarget) => {
    let closest = scaleMidi[0];
    let bestDist = Infinity;
    for (const sm of scaleMidi) {
      const d = Math.abs(sm - midiTarget);
      if (d < bestDist) {
        bestDist = d;
        closest = sm;
      }
    }
    return closest;
  };

  if (baseNotes.length >= 4) {
    // Build rhythmic call-and-response + harmonic 3rd/5th motif variations from phrase notes
    const motifOffsets = [0, 4, 7, 4, 2, 5, 7, 12];
    const inspNotes = [];
    for (let i = 0; i < baseNotes.length; i++) {
      const src = baseNotes[i];
      const dur = src.endTime - src.startTime;
      const offset = motifOffsets[i % motifOffsets.length];
      const shiftedMidi = snapToScale(src.midi + (i % 3 === 1 ? offset : 0));

      if (dur >= 0.36) {
        // Split longer held note into a musical two-note arpeggiated phrase
        const midTime = Number(((src.startTime + src.endTime) / 2).toFixed(3));
        const secondMidi = snapToScale(shiftedMidi + (i % 2 === 0 ? 4 : -3));
        inspNotes.push({
          id: `insp-${inspNotes.length}`,
          midi: shiftedMidi,
          noteName: midiToNoteName(shiftedMidi),
          freq: midiToFreq(shiftedMidi),
          startTime: src.startTime,
          endTime: midTime,
          velocity: 92,
        });
        inspNotes.push({
          id: `insp-${inspNotes.length}`,
          midi: secondMidi,
          noteName: midiToNoteName(secondMidi),
          freq: midiToFreq(secondMidi),
          startTime: midTime,
          endTime: src.endTime,
          velocity: 84,
        });
      } else {
        inspNotes.push({
          id: `insp-${inspNotes.length}`,
          midi: shiftedMidi,
          noteName: midiToNoteName(shiftedMidi),
          freq: midiToFreq(shiftedMidi),
          startTime: src.startTime,
          endTime: src.endTime,
          velocity: 90,
        });
      }
    }
    return { notes: inspNotes, keyInfo };
  }

  // Fallback rhythmic inspiration phrase across the track duration if source had few pitched notes
  const pattern = [0, 2, 4, 7, 5, 4, 2, 0];
  const stepDur = 0.5;
  const inspNotes = [];
  for (let t = 0, step = 0; t + 0.35 < duration; t += stepDur, step++) {
    const m = scaleMidi[pattern[step % pattern.length] % scaleMidi.length];
    inspNotes.push({
      id: `insp-${step}`,
      midi: m,
      noteName: midiToNoteName(m),
      freq: midiToFreq(m),
      startTime: Number(t.toFixed(3)),
      endTime: Number((t + stepDur * 0.85).toFixed(3)),
      velocity: step % 4 === 0 ? 100 : 80,
    });
  }
  return { notes: inspNotes, keyInfo };
}

// Encode notes into a valid Standard MIDI File (Format 0, 480 ticks/quarter, 120 BPM)
export function encodeNotesToMidiBlob(notes = [], bpm = 120) {
  const ticksPerBeat = 480;
  const ticksPerSec = (ticksPerBeat * bpm) / 60;

  const events = [];
  for (const n of notes) {
    const startTick = Math.max(0, Math.round(n.startTime * ticksPerSec));
    const endTick = Math.max(startTick + 30, Math.round(n.endTime * ticksPerSec));
    const vel = Math.max(30, Math.min(127, n.velocity || 90));
    events.push({ tick: startTick, type: 0x90, note: n.midi, vel });
    events.push({ tick: endTick, type: 0x80, note: n.midi, vel: 0 });
  }
  events.sort((a, b) => a.tick - b.tick || a.type - b.type);

  const writeVarLen = (val, out) => {
    let buffer = val & 0x7f;
    while ((val >>= 7)) {
      buffer <<= 8;
      buffer |= (val & 0x7f) | 0x80;
    }
    while (true) {
      out.push(buffer & 0xff);
      if (buffer & 0x80) buffer >>= 8;
      else break;
    }
  };

  const trackBytes = [];
  // Tempo meta event: FF 51 03 tt tt tt (microseconds per quarter note)
  const mpqn = Math.round(60000000 / bpm);
  trackBytes.push(0x00, 0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff);

  let lastTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    writeVarLen(delta, trackBytes);
    trackBytes.push(ev.type, ev.note & 0x7f, ev.vel & 0x7f);
  }
  // End of track
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // header length 6
    0x00, 0x00, // Format 0
    0x00, 0x01, // 1 track
    (ticksPerBeat >> 8) & 0xff,
    ticksPerBeat & 0xff,
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (trackBytes.length >> 24) & 0xff,
    (trackBytes.length >> 16) & 0xff,
    (trackBytes.length >> 8) & 0xff,
    trackBytes.length & 0xff,
  ];

  const fileBytes = new Uint8Array(header.length + trackBytes.length);
  fileBytes.set(header, 0);
  fileBytes.set(trackBytes, header.length);
  return new Blob([fileBytes], { type: 'audio/midi' });
}
