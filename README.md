# Honeyfa Studio — Audio & YouTube Track Splitter + Synced Lyrics

Standalone multi-track audio stem separation studio and synced lyrics player built with Node.js, Express, Vite, React, and Web Audio API.

## Features

1. **Dual Audio Input**
   - **Upload Audio Files:** Drag & drop or select `.mp3`, `.wav`, `.flac`, `.m4a`, `.ogg`, `.aac`, or `.webm` files (parses ID3/Vorbis/MP4 metadata, cover art, and embedded lyrics).
   - **YouTube Link Extraction:** Paste any `youtube.com` or `youtu.be` URL to extract audio (`yt-dlp` via `youtube-dl-exec` + `ffmpeg-static`, with `youtubei.js` fallback) and timed captions/transcripts.
   - **Built-in Demo Track:** Instant 24-second multi-part stereo showcase with synced lyrics.

2. **4-Stem & 6-Stem Track Separation + iOS Glass Timeline Editor**
   - Switch between **4 Stems** (`Vocals`, `Drums`, `Bass`, `Other`) and **6 Stems** (`Vocals`, `Drums`, `Bass`, `Piano / Keys`, `Guitar`, `Other`).
   - **Fast Spectral DSP Engine:** Custom Web Worker executing Hann-windowed STFT, Harmonic-Percussive Source Separation (HPSS), Mid-Side center dominance, and partition-of-unity Wiener masking.
   - **AI HTDemucs Engine (Optional):** Browser-side neural separation via `demucs-web` + `onnxruntime-web` (WebGPU/WASM).
   - **DAW Multi-Track Controls:** Sample-accurate Web Audio playback with per-stem **Mute (M)**, **Solo (S)**, **Volume**, **Stereo Pan**, live **VU level meters**, interactive timeline scrubbing, **1x–8x zoom**, **A/B loop region** selection on the ruler, speed control (`0.5x–1.5x`), individual stem `.wav` export, and full custom mix `.wav` export.

3. **Dedicated Synced Lyrics Studio**
   - Multi-source lyrics pipeline: YouTube timed captions, embedded ID3 lyrics, LRCLIB / Lyrics.ovh fallback lookup, and optional local **Whisper AI** vocal transcription (`@huggingface/transformers`).
   - Auto-scrolling highlighted active line, click-any-line-to-seek, sync offset nudge (`±0.2s`), **Karaoke (Mute Vocals)** & **Vocals Only** quick toggles, **Tap-to-Sync**, `.lrc`/`.srt` import & `.lrc` export.

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5175` in your browser.
