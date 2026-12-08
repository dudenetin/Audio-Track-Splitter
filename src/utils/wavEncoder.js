// Encodes AudioBuffer or stereo Float32Arrays to 16-bit PCM WAV Blob

export function encodeAudioBufferToWav(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const left = audioBuffer.getChannelData(0);
  const right = numChannels > 1 ? audioBuffer.getChannelData(1) : left;

  return encodeChannelsToWav(left, right, sampleRate, numChannels);
}

export function encodeChannelsToWav(left, right, sampleRate = 44100, numChannels = 2) {
  const length = left.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    if (numChannels === 2) {
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function renderMixToWav(stemBuffers, stemStates, masterVolume = 1.0) {
  const keys = Object.keys(stemBuffers).filter((k) => stemBuffers[k]);
  if (keys.length === 0) throw new Error('No stem buffers available to export.');

  const ref = stemBuffers[keys[0]];
  const sampleRate = ref.sampleRate;
  const length = ref.length;
  const offline = new OfflineAudioContext(2, length, sampleRate);

  const anySolo = keys.some((k) => stemStates[k]?.solo);

  for (const key of keys) {
    const state = stemStates[key] || { volume: 1, muted: false, solo: false, pan: 0 };
    const audible = anySolo ? state.solo && !state.muted : !state.muted;
    const gainVal = audible ? (state.volume ?? 1) * masterVolume : 0;
    if (gainVal <= 0.0001) continue;

    const src = offline.createBufferSource();
    src.buffer = stemBuffers[key];

    const panner = offline.createStereoPanner();
    panner.pan.value = state.pan ?? 0;

    const gain = offline.createGain();
    gain.gain.value = gainVal;

    src.connect(panner);
    panner.connect(gain);
    gain.connect(offline.destination);
    src.start(0);
  }

  const rendered = await offline.startRendering();
  return encodeAudioBufferToWav(rendered);
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
