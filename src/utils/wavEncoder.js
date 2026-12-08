// Encodes AudioBuffer to 16-bit PCM WAV, applies Studio Voice FX offline, and transcodes to MP3 / FLAC via /api/transcode

export function encodeAudioBufferToWav(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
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
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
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

function connectStudioVoiceChain(offline, sourceNode, destNode) {
  const hpf = offline.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = 78;

  const warmth = offline.createBiquadFilter();
  warmth.type = 'lowshelf';
  warmth.frequency.value = 195;
  warmth.gain.value = 2.4;

  const demud = offline.createBiquadFilter();
  demud.type = 'peaking';
  demud.frequency.value = 380;
  demud.Q.value = 1.1;
  demud.gain.value = -2.6;

  const presence = offline.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 3800;
  presence.Q.value = 1.0;
  presence.gain.value = 3.4;

  const air = offline.createBiquadFilter();
  air.type = 'highshelf';
  air.frequency.value = 10500;
  air.gain.value = 2.2;

  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -19;
  comp.knee.value = 12;
  comp.ratio.value = 3.2;
  comp.attack.value = 0.004;
  comp.release.value = 0.14;

  sourceNode.connect(hpf);
  hpf.connect(warmth);
  warmth.connect(demud);
  demud.connect(presence);
  presence.connect(air);
  air.connect(comp);
  comp.connect(destNode);
}

export async function renderSingleStemToWav(buffer, isVocals = false, studioVoiceEnabled = false) {
  if (!isVocals || !studioVoiceEnabled) {
    return encodeAudioBufferToWav(buffer);
  }
  const offline = new OfflineAudioContext(2, buffer.length, buffer.sampleRate);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  connectStudioVoiceChain(offline, src, offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return encodeAudioBufferToWav(rendered);
}

export async function renderMixToWav(stemBuffers, stemStates, masterVolume = 1.0, studioVoiceEnabled = true) {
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

    if (key === 'vocals' && studioVoiceEnabled) {
      connectStudioVoiceChain(offline, src, panner);
    } else {
      src.connect(panner);
    }
    panner.connect(gain);
    gain.connect(offline.destination);
    src.start(0);
  }

  const rendered = await offline.startRendering();
  return encodeAudioBufferToWav(rendered);
}

export async function exportAudioInFormat(wavBlob, filenameBase, format = 'mp3') {
  const safeFormat = ['mp3', 'flac', 'wav'].includes(format) ? format : 'wav';
  if (safeFormat === 'wav') {
    triggerBlobDownload(wavBlob, `${filenameBase}.wav`);
    return;
  }

  const fd = new FormData();
  fd.append('audio', wavBlob, `${filenameBase}.wav`);
  const res = await fetch(`/api/transcode?format=${encodeURIComponent(safeFormat)}`, {
    method: 'POST',
    body: fd,
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Transcode to ${safeFormat.toUpperCase()} failed`);
  }
  const outBlob = await res.blob();
  triggerBlobDownload(outBlob, `${filenameBase}.${safeFormat}`);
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
