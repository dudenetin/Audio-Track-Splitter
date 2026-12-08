import React from 'react';
import { Download, Pause, Play, Repeat, SkipBack, Volume2 } from 'lucide-react';
import { formatDetailedTime } from '../utils/lrcParser.js';

export default function TransportBar({
  hasAudio,
  isPlaying,
  currentTime,
  duration,
  playbackRate,
  masterVolume,
  loopEnabled,
  exportFormat,
  onExportFormatChange,
  isExportingMix,
  onTogglePlay,
  onStopRewind,
  onSeek,
  onSpeedChange,
  onMasterVolumeChange,
  onToggleLoop,
  onExportMix,
}) {
  return (
    <footer className="transport-bar">
      <div className="transport-left">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={!hasAudio}
          onClick={onStopRewind}
          title="Rewind to start (Home)"
          style={{ padding: 8, borderRadius: '50%' }}
        >
          <SkipBack size={15} />
        </button>

        <button
          type="button"
          className="play-btn"
          disabled={!hasAudio}
          onClick={onTogglePlay}
          title="Play / Pause (Space)"
        >
          {isPlaying ? <Pause size={17} /> : <Play size={17} style={{ marginLeft: 2 }} />}
        </button>

        <div className="time-readout">
          <span>{formatDetailedTime(currentTime)}</span>
          <span style={{ color: 'var(--text-muted)', margin: '0 6px' }}>/</span>
          <span style={{ color: 'var(--text-secondary)' }}>{formatDetailedTime(duration)}</span>
        </div>

        <button
          type="button"
          className={`btn ${loopEnabled ? 'btn-active' : 'btn-secondary'}`}
          disabled={!hasAudio}
          onClick={onToggleLoop}
          title="Toggle A/B Loop (drag across ruler to customize region)"
        >
          <Repeat size={13} />
          Loop
        </button>
      </div>

      <div className="transport-center" style={{ flex: 1, maxWidth: 380 }}>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.05}
          value={Math.min(currentTime, duration || 0)}
          disabled={!hasAudio}
          onChange={(e) => onSeek(Number(e.target.value))}
          style={{ width: '100%', accentColor: 'var(--accent)', cursor: 'pointer' }}
        />
      </div>

      <div className="transport-right">
        <select
          value={playbackRate}
          disabled={!hasAudio}
          onChange={(e) => onSpeedChange(Number(e.target.value))}
          className="glass-select"
          title="Playback Speed"
        >
          <option value={0.5}>0.5x</option>
          <option value={0.75}>0.75x</option>
          <option value={0.9}>0.9x</option>
          <option value={1}>1.0x</option>
          <option value={1.15}>1.15x</option>
          <option value={1.25}>1.25x</option>
          <option value={1.5}>1.5x</option>
        </select>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: 105 }}>
          <Volume2 size={14} color="#94a3b8" />
          <input
            type="range"
            min={0}
            max={1.25}
            step={0.01}
            value={masterVolume}
            onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
            style={{ width: '100%', accentColor: '#0a84ff', cursor: 'pointer' }}
            title={`Master Volume: ${Math.round(masterVolume * 100)}%`}
          />
        </div>

        <div className="engine-toggle" title="Export Format (MP3 is ~10x smaller than WAV)">
          {['mp3', 'flac', 'wav'].map((fmt) => (
            <button
              key={fmt}
              type="button"
              className={`engine-pill ${exportFormat === fmt ? 'active' : ''}`}
              onClick={() => onExportFormatChange(fmt)}
              style={{ textTransform: 'uppercase', fontSize: 10.5, padding: '4px 8px' }}
            >
              {fmt}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-primary"
          disabled={!hasAudio || isExportingMix}
          onClick={onExportMix}
          title={`Export custom mix as .${exportFormat.toUpperCase()}`}
        >
          <Download size={13} />
          {isExportingMix ? 'Exporting...' : `Export .${exportFormat.toUpperCase()}`}
        </button>

        <span className="credit-pill">by Mohammed Mujib</span>
      </div>
    </footer>
  );
}
