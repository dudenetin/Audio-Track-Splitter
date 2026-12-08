import React, { useRef, useState } from 'react';
import { AudioWaveform, Cpu, Layers, PlayCircle, Sparkles, Trash2, Upload, Youtube } from 'lucide-react';

export default function SourceInputBar({
  onUploadFile,
  onSubmitYouTube,
  onClearAll,
  onLoadDemo,
  engine,
  onEngineChange,
  stemCount,
  onStemCountChange,
  hasAudio,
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

  const handleClear = () => {
    setYtUrl('');
    onClearAll();
  };

  return (
    <header className="source-bar">
      <div className="brand">
        <div className="brand-icon">
          <AudioWaveform size={17} />
        </div>
        <div>
          <div className="brand-title">Honeyfa Studio</div>
          <div className="brand-sub">AI Stem &amp; Tune Workspace</div>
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
          <Upload size={14} />
          Upload
        </button>

        <form className="yt-form" onSubmit={handleYouTubeSubmit}>
          <Youtube size={16} color="#ff453a" style={{ flexShrink: 0 }} />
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
            Generate
          </button>
        </form>

        {(hasAudio || ytUrl.trim()) && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={isBusy}
            onClick={handleClear}
            title="Clear current track, stems & URL to start fresh"
          >
            <Trash2 size={14} />
            Clear
          </button>
        )}

        <button
          type="button"
          className="btn btn-ghost"
          disabled={isBusy}
          onClick={onLoadDemo}
          title="Load built-in multi-instrument demo song + synced lyrics"
        >
          <PlayCircle size={14} />
          Demo
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div className="engine-toggle" title="Choose number of separated audio stems">
          <button
            type="button"
            className={`engine-pill ${stemCount === 4 ? 'active' : ''}`}
            disabled={isBusy}
            onClick={() => onStemCountChange(4)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Layers size={12} />
              4 Stems
            </span>
          </button>
          <button
            type="button"
            className={`engine-pill ${stemCount === 6 ? 'active' : ''}`}
            disabled={isBusy}
            onClick={() => onStemCountChange(6)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Layers size={12} />
              6 Stems
            </span>
          </button>
        </div>

        <div className="engine-toggle" title="Choose Audio Separation Engine">
          <button
            type="button"
            className={`engine-pill ${engine === 'dsp' ? 'active' : ''}`}
            disabled={isBusy}
            onClick={() => onEngineChange('dsp')}
            title="Instant local Spectral + Noise Isolation Engine"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Cpu size={12} />
              Quick
            </span>
          </button>
          <button
            type="button"
            className={`engine-pill ${engine === 'demucs' ? 'active' : ''}`}
            disabled={isBusy}
            onClick={() => onEngineChange('demucs')}
            title="Neural AI Engine in browser WebGPU/WASM (downloads once & caches)"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={12} />
              AI Engine
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
