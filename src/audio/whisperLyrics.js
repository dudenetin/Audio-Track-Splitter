// Local Browser AI Whisper Lyrics Transcription (@huggingface/transformers)
// Runs on the isolated Vocals stem (16 kHz mono) to generate synced lyric lines.

let cachedTranscriber = null;
let cachedModelId = null;

async function resampleToMono16k(audioBuffer) {
  const targetRate = 16000;
  const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * targetRate));
  const offline = new OfflineAudioContext(1, targetLength, targetRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

export async function transcribeVocalsToLyrics(audioBuffer, onProgress, modelId = 'onnx-community/whisper-tiny') {
  onProgress?.(0.05, 'Initializing Whisper ASR model...');
  const { pipeline } = await import('@huggingface/transformers');

  if (!cachedTranscriber || cachedModelId !== modelId) {
    const hasWebGpu = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
    cachedTranscriber = await pipeline('automatic-speech-recognition', modelId, {
      device: hasWebGpu ? 'webgpu' : 'wasm',
      progress_callback: (info) => {
        if (info?.status === 'progress' && typeof info.progress === 'number') {
          onProgress?.(0.05 + (info.progress / 100) * 0.45, `Loading Whisper weights (${Math.round(info.progress)}%)...`);
        }
      },
    });
    cachedModelId = modelId;
  }

  onProgress?.(0.55, 'Preparing 16 kHz vocal audio...');
  const mono16k = await resampleToMono16k(audioBuffer);

  onProgress?.(0.65, 'Transcribing vocals with timestamps...');
  const output = await cachedTranscriber(mono16k, {
    return_timestamps: true,
    chunk_length_s: 25,
    stride_length_s: 5,
  });

  const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
  const lines = chunks
    .map((chunk, idx) => {
      const [start, end] = chunk.timestamp || [];
      const text = (chunk.text || '').trim();
      if (start == null || !text) return null;
      return {
        id: `whisper-${idx}-${Math.round(start * 1000)}`,
        time: Number(start.toFixed(3)),
        endTime: end != null ? Number(end.toFixed(3)) : Number((start + 3.5).toFixed(3)),
        text,
      };
    })
    .filter(Boolean);

  onProgress?.(1, `Transcribed ${lines.length} lyric segments`);
  return {
    source: 'whisper-ai',
    isSynced: lines.length > 0,
    lines,
    rawLrc: '',
  };
}
