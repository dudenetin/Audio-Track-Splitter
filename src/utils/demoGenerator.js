// Synthesizes a stereo 24-second multi-part demo song (Vocals-range lead, Drums, Bass, Stereo Keys)
// plus matching synced lyrics so the app works immediately even without an external file.

export const DEMO_SYNCED_LYRICS = [
  { id: 'demo-0', time: 0.0, endTime: 4.0, text: 'Midnight pulse across the studio glass' },
  { id: 'demo-1', time: 4.0, endTime: 8.0, text: 'Four clean channels let the rhythm pass' },
  { id: 'demo-2', time: 8.0, endTime: 12.0, text: 'Solo the vocals or drop out the bass' },
  { id: 'demo-3', time: 12.0, endTime: 16.0, text: 'Every frequency finds its own space' },
  { id: 'demo-4', time: 16.0, endTime: 20.0, text: 'Lock in the chorus and loop the refrain' },
  { id: 'demo-5', time: 20.0, endTime: 24.0, text: 'HoneyFa Studio running crystal in your lane' },
];

export function generateDemoAudioBuffer(audioCtx) {
  const sampleRate = audioCtx.sampleRate || 44100;
  const duration = 24;
  const length = Math.floor(sampleRate * duration);
  const buffer = audioCtx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  const bpm = 120;
  const beatSec = 60 / bpm; // 0.5s
  const eighthSec = beatSec / 2; // 0.25s

  // Chord progression (Am - F - C - G) in 2-second bars
  const chords = [
    [220.0, 261.63, 329.63, 440.0], // Am
    [174.61, 220.0, 261.63, 349.23], // F
    [261.63, 329.63, 392.0, 523.25], // C
    [196.0, 246.94, 293.66, 392.0], // G
  ];
  const bassNotes = [110.0, 87.31, 130.81, 98.0];
  const melodyNotes = [
    440.0, 523.25, 659.25, 587.33, 523.25, 440.0, 392.0, 440.0,
    349.23, 440.0, 523.25, 440.0, 392.0, 349.23, 329.63, 349.23,
    523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 440.0, 523.25,
    392.0, 493.88, 587.33, 659.25, 587.33, 493.88, 440.0, 392.0,
  ];

  // Deterministic pseudo-random for hi-hat/snare noise
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646 * 2 - 1;
  };

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const barIdx = Math.floor(t / 2) % 4;
    const barPhase = t % 2;
    const beatPhase = t % beatSec;
    const eighthPhase = t % eighthSec;

    // 1. BASS (center panned, 87-130 Hz fundamental + warm 2nd harmonic)
    const bassFreq = bassNotes[barIdx];
    const bassBeat = t % beatSec;
    const bassEnv = Math.exp(-bassBeat * 4.5) * 0.42;
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.8 +
        Math.sin(4 * Math.PI * bassFreq * t) * 0.22) *
      bassEnv;

    // 2. DRUMS (Kick on beats, Snare on beats 2 & 4, Hi-hat on 8ths)
    const beatNum = Math.floor(t / beatSec) % 4;
    // Kick
    const kickFreq = 48 + 115 * Math.exp(-beatPhase * 28);
    const kickEnv = Math.exp(-beatPhase * 12);
    const kick = Math.sin(2 * Math.PI * kickFreq * beatPhase) * kickEnv * 0.55;

    // Snare on beat 1 & 3 (2 & 4 in 1-based)
    let snare = 0;
    if (beatNum === 1 || beatNum === 3) {
      const snareEnv = Math.exp(-beatPhase * 18);
      snare = (nextRand() * 0.75 + Math.sin(2 * Math.PI * 195 * beatPhase) * 0.35) * snareEnv * 0.36;
    }

    // Hi-hat (stereo shimmer)
    const hatEnv = Math.exp(-eighthPhase * 42);
    const hatNoise = nextRand();
    const hatL = hatNoise * hatEnv * 0.14;
    const hatR = -hatNoise * hatEnv * 0.14;

    // 3. OTHER / INSTRUMENTS (Wide stereo Rhodes chords + subtle shimmer)
    const chord = chords[barIdx];
    const chordEnv = Math.min(1, barPhase * 8) * Math.exp(-barPhase * 0.85) * 0.11;
    let padL = 0;
    let padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      const detuneL = Math.sin(2 * Math.PI * (f * 0.997) * t);
      const detuneR = Math.sin(2 * Math.PI * (f * 1.003) * t);
      const panSign = c % 2 === 0 ? 1.15 : 0.7;
      padL += detuneL * panSign * chordEnv;
      padR += detuneR * (1.85 - panSign) * chordEnv;
    }

    // 4. VOCAL-BAND FORMANT LEAD (Center-panned harmonic melody 330-800 Hz + formants)
    const noteStep = Math.floor(t / 0.75) % melodyNotes.length;
    const notePhase = t % 0.75;
    const vFreq = melodyNotes[noteStep];
    const vibrato = 1 + 0.008 * Math.sin(2 * Math.PI * 5.4 * t);
    const vEnv = Math.min(1, notePhase * 18) * Math.exp(-notePhase * 1.8) * 0.24;
    const vf = vFreq * vibrato;
    const vocalLead =
      (Math.sin(2 * Math.PI * vf * t) * 0.65 +
        Math.sin(2 * Math.PI * vf * 2 * t) * 0.35 +
        Math.sin(2 * Math.PI * vf * 3 * t) * 0.18 +
        Math.sin(2 * Math.PI * vf * 4 * t) * 0.08) *
      vEnv;

    const mixL = Math.tanh(bass + kick + snare + hatL + padL + vocalLead);
    const mixR = Math.tanh(bass + kick + snare + hatR + padR + vocalLead);
    left[i] = mixL * 0.85;
    right[i] = mixR * 0.85;
  }

  return buffer;
}
