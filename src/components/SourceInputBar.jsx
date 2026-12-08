import React, { useRef, useState } from 'react';
import { AudioWaveform, Cpu, Sparkles, Upload, Youtube, PlayCircle } from 'lucide-react';

export default function SourceInputBar({
  onUploadFile,
  onSubmitYouTube,
  onLoadDemo,
  engine,
  onEngineChange,
  isBusy,
}) {
  const [ytUrl, setYtUrl] = useState('');
  const fileInputRef = useRef(null);

  const handleYouTubeSubmit = (e) => {
    e.preventDefault();
    if (!ytUrl.trim() || isBusy) return;
    onSubmitYouTube(ytUrl.trim());
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadFile(file);
      e.target.value = '';
    }
  };

  return (
    <header className="source-bar">
      <div className="brand">
        <div className="brand-icon">
          <AudioWaveform size={18} />
        </div>
        <div>
          <div className="brand-title">StemLab Studio</div>
          <div className="brand-sub">Track Splitter &amp; Synced Lyrics</div>
        </div>
      </div>

      <div className="input-cluster">
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg,.aac,.webm"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />

        <button
          type="button"
          className="btn btn-secondary"
          disabled={isBusy}
          onClick={() => fileInputRef.current?.click()}
          title="Upload MP3, WAV, FLAC, M4A, or OGG"
        >
          <Upload size={15} />
          Upload MP3 / Audio
        </button>

        <form className="yt-form" onSubmit={handleYouTubeSubmit}>
          <Youtube size={16} color="#ff4e45" style={{ flexShrink: 0 }} />
          <input
            type="text"
            className="yt-input"
            placeholder="Paste YouTube URL (watch?v=... or youtu.be/...)"
            value={ytUrl}
            onChange={(e) => setYtUrl(e.target.value)}
            disabled={isBusy}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={isBusy || !ytUrl.trim()}
          >
            Split Link
          </button>
        </form>

        <button
          type="button"
          className="btn btn-ghost"
          disabled={isBusy}
          onClick={onLoadDemo}
          title="Load built-in multi-instrument demo song + synced lyrics"
        >
          <PlayCircle size={15} />
          Demo Track
        </button>
      </div>

      <div className="engine-toggle" title="Choose Stem Separation Engine">
        <button
          type="button"
          className={`engine-pill ${engine === 'dsp' ? 'active' : ''}`}
          disabled={isBusy}
          onClick={() => onEngineChange('dsp')}
          title="Instant local Spectral + HPSS + Mid/Side separation (zero model download)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Cpu size={13} />
            Fast DSP
          </span>
        </button>
        <button
          type="button"
          className={`engine-pill ${engine === 'demucs' ? 'active' : ''}`}
          disabled={isBusy}
          onClick={() => onEngineChange('demucs')}
          title="Neural AI HTDemucs ONNX in browser WebGPU/WASM (downloads ~172 MB once)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={13} />
            AI HTDemucs
          </span>
        </button>
      </div>
    </header>
  );
}
