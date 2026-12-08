import { separateWithAiDemucs } from './aiDemucsSeparator.js';

export function computeWaveformPeaks(audioBuffer, numBuckets = 900) {
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;
  const peaks = new Float32Array(numBuckets);
  const step = Math.max(1, Math.floor(left.length / numBuckets));
  for (let b = 0; b < numBuckets; b++) {
    const start = b * step;
    const end = Math.min(left.length, start + step);
    let maxVal = 0;
    const innerStep = Math.max(1, Math.floor(step / 32));
    for (let i = start; i < end; i += innerStep) {
      const amp = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (amp > maxVal) maxVal = amp;
    }
    peaks[b] = Math.min(1, maxVal);
  }
  return peaks;
}

export function separateWithDspWorker(audioBuffer, audioCtx, stemCount = 4, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./dspSeparator.worker.js', import.meta.url), {
      type: 'module',
    });

    const leftCopy = new Float32Array(audioBuffer.getChannelData(0));
    const rightCopy = new Float32Array(
      audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : leftCopy
    );
    const sampleRate = audioBuffer.sampleRate;

    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress, msg.phase);
      } else if (msg.type === 'complete') {
        worker.terminate();
        const stemBuffers = {};
        for (const [key, s] of Object.entries(msg.stems)) {
          const buf = audioCtx.createBuffer(2, s.left.length, sampleRate);
          buf.copyToChannel(s.left, 0);
          buf.copyToChannel(s.right, 1);
          stemBuffers[key] = buf;
        }
        resolve({ stemBuffers, peaks: msg.peaks });
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Audio DSP worker failed.'));
    };

    worker.postMessage(
      { left: leftCopy, right: rightCopy, sampleRate, stemCount },
      [leftCopy.buffer, rightCopy.buffer]
    );
  });
}

export async function runStemSeparation({ audioBuffer, audioCtx, engine = 'dsp', stemCount = 4, onProgress }) {
  if (engine === 'demucs') {
    return await separateWithAiDemucs(audioBuffer, audioCtx, stemCount, onProgress);
  }
  return await separateWithDspWorker(audioBuffer, audioCtx, stemCount, onProgress);
}
