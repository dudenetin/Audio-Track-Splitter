// Optional Neural AI Stem Separation using demucs-web (HTDemucs ONNX via WebGPU/WASM)

function computePeaks(left, right, numBuckets = 900) {
  const peaks = new Float32Array(numBuckets);
  const step = Math.max(1, Math.floor(left.length / numBuckets));
  for (let b = 0; b < numBuckets; b++) {
    const start = b * step;
    const end = Math.min(left.length, start + step);
    let maxVal = 0;
    for (let i = start; i < end; i += Math.max(1, Math.floor(step / 32))) {
      const amp = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (amp > maxVal) maxVal = amp;
    }
    peaks[b] = Math.min(1, maxVal);
  }
  return peaks;
}

async function resampleToStereo44k(audioBuffer) {
  const targetRate = 44100;
  if (audioBuffer.sampleRate === targetRate && audioBuffer.numberOfChannels >= 2) {
    return {
      left: audioBuffer.getChannelData(0),
      right: audioBuffer.getChannelData(1),
    };
  }
  const targetLength = Math.ceil(audioBuffer.duration * targetRate);
  const offline = new OfflineAudioContext(2, targetLength, targetRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return {
    left: rendered.getChannelData(0),
    right: rendered.getChannelData(1),
  };
}

let cachedProcessor = null;
let loadedModelUrl = null;

export async function separateWithAiDemucs(audioBuffer, audioCtx, onProgress) {
  onProgress?.(0.03, 'Loading ONNX Runtime & Demucs engine...');
  const ort = await import('onnxruntime-web');
  const { DemucsProcessor, CONSTANTS } = await import('demucs-web');

  // Serve WASM runtime files via jsDelivr matching installed version if not bundled locally
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/';

  const modelUrl = CONSTANTS?.DEFAULT_MODEL_URL ||
    'https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx';

  if (!cachedProcessor || loadedModelUrl !== modelUrl) {
    cachedProcessor = new DemucsProcessor({
      ort,
      onProgress: (p) => {
        const val = typeof p === 'number' ? p : p?.progress ?? 0;
        onProgress?.(0.05 + val * 0.4, 'Downloading / initializing HTDemucs model (~172 MB)...');
      },
      onLog: (phase, msg) => {
        onProgress?.(undefined, `[HTDemucs] ${phase}: ${msg}`);
      },
    });

    await cachedProcessor.loadModel(modelUrl);
    loadedModelUrl = modelUrl;
  }

  onProgress?.(0.48, 'Resampling audio to 44.1 kHz stereo...');
  const { left, right } = await resampleToStereo44k(audioBuffer);

  onProgress?.(0.55, 'Running HTDemucs neural separation...');
  const result = await cachedProcessor.separate(left, right);

  const makeBuffer = (stemObj) => {
    const len = stemObj.left.length;
    const buf = audioCtx.createBuffer(2, len, 44100);
    buf.copyToChannel(new Float32Array(stemObj.left), 0);
    buf.copyToChannel(new Float32Array(stemObj.right), 1);
    return buf;
  };

  onProgress?.(0.95, 'Building multi-track stem waveforms...');
  const stemBuffers = {
    vocals: makeBuffer(result.vocals),
    drums: makeBuffer(result.drums),
    bass: makeBuffer(result.bass),
    other: makeBuffer(result.other),
  };

  const peaks = {
    vocals: computePeaks(result.vocals.left, result.vocals.right),
    drums: computePeaks(result.drums.left, result.drums.right),
    bass: computePeaks(result.bass.left, result.bass.right),
    other: computePeaks(result.other.left, result.other.right),
  };

  onProgress?.(1, 'AI HD separation complete');
  return { stemBuffers, peaks };
}
