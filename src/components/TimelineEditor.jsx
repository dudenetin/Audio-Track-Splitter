import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Drum,
  Guitar,
  Mic2,
  Music,
  RefreshCw,
  Upload,
  Waves,
  ZoomIn,
  ZoomOut,
  Repeat,
} from 'lucide-react';
import { formatDisplayTime } from '../utils/lrcParser.js';

export const STEM_META = [
  { key: 'vocals', label: 'Vocals', subtitle: 'Lead & harmonies', color: '#ff5e7e', Icon: Mic2 },
  { key: 'drums', label: 'Drums', subtitle: 'Kick, snare & hats', color: '#f59e0b', Icon: Drum },
  { key: 'bass', label: 'Bass', subtitle: 'Sub & bassline', color: '#06b6d4', Icon: Waves },
  { key: 'other', label: 'Other', subtitle: 'Guitars, keys & synths', color: '#8b5cf6', Icon: Guitar },
];

function WaveformCanvas({
  peaks,
  color,
  duration,
  currentTime,
  viewStart,
  viewEnd,
  dimmed,
  loopEnabled,
  loopStart,
  loopEnd,
  onSeek,
}) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [size, setSize] = useState({ width: 600, height: 96 });
  const isDraggingRef = useRef(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const { width, height } = size;
    ctx.clearRect(0, 0, width, height);

    // Subtle center axis line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    // Loop highlight region
    const span = Math.max(0.0001, viewEnd - viewStart);
    if (loopEnabled && duration > 0 && loopEnd > loopStart) {
      const lx1 = ((loopStart / duration - viewStart) / span) * width;
      const lx2 = ((loopEnd / duration - viewStart) / span) * width;
      if (lx2 >= 0 && lx1 <= width) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.11)';
        ctx.fillRect(Math.max(0, lx1), 0, Math.min(width, lx2) - Math.max(0, lx1), height);
      }
    }

    // Draw mirrored waveform bars
    if (peaks && peaks.length > 0) {
      const barW = 2;
      const gap = 1;
      const stepPx = barW + gap;
      const numBars = Math.floor(width / stepPx);
      const midY = height / 2;
      const maxAmp = height * 0.42;

      const playFrac = duration > 0 ? currentTime / duration : 0;

      for (let i = 0; i < numBars; i++) {
        const normX = i / Math.max(1, numBars);
        const songFrac = viewStart + normX * span;
        const peakIdx = Math.min(peaks.length - 1, Math.max(0, Math.floor(songFrac * peaks.length)));
        const amp = Math.max(0.03, peaks[peakIdx]);
        const barH = amp * maxAmp;

        const isPlayed = songFrac <= playFrac;
        ctx.fillStyle = dimmed
          ? 'rgba(100, 116, 139, 0.35)'
          : isPlayed
          ? color
          : `${color}66`;

        const x = i * stepPx;
        ctx.fillRect(x, midY - barH, barW, barH * 2);
      }
    }

    // Playhead vertical needle
    if (duration > 0) {
      const playFrac = currentTime / duration;
      const px = ((playFrac - viewStart) / span) * width;
      if (px >= -2 && px <= width + 2) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.stroke();
      }
    }
  }, [peaks, color, duration, currentTime, viewStart, viewEnd, dimmed, loopEnabled, loopStart, loopEnd, size]);

  const timeFromPointer = (e) => {
    if (!wrapRef.current || duration <= 0) return 0;
    const rect = wrapRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const songFrac = viewStart + frac * (viewEnd - viewStart);
    return Math.max(0, Math.min(duration, songFrac * duration));
  };

  return (
    <div
      ref={wrapRef}
      className="stem-waveform-wrap"
      onPointerDown={(e) => {
        isDraggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        onSeek(timeFromPointer(e));
      }}
      onPointerMove={(e) => {
        if (isDraggingRef.current) onSeek(timeFromPointer(e));
      }}
      onPointerUp={() => {
        isDraggingRef.current = false;
      }}
    >
      <canvas ref={canvasRef} />
    </div>
  );
}

function RulerCanvas({
  duration,
  currentTime,
  viewStart,
  viewEnd,
  loopEnabled,
  loopStart,
  loopEnd,
  onSeek,
  onSetLoopRange,
}) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [size, setSize] = useState({ width: 600, height: 32 });
  const dragOriginRef = useRef(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const { width, height } = size;
    ctx.clearRect(0, 0, width, height);

    if (duration <= 0) return;

    const span = Math.max(0.0001, viewEnd - viewStart);
    const startSec = viewStart * duration;
    const endSec = viewEnd * duration;
    const visibleSec = endSec - startSec;

    // Loop bar at top of ruler
    if (loopEnabled && loopEnd > loopStart) {
      const lx1 = ((loopStart / duration - viewStart) / span) * width;
      const lx2 = ((loopEnd / duration - viewStart) / span) * width;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.fillRect(Math.max(0, lx1), 0, Math.min(width, lx2) - Math.max(0, lx1), 7);
    }

    // Determine clean tick spacing
    const targetTicks = Math.max(4, Math.floor(width / 90));
    const rawStep = visibleSec / targetTicks;
    const niceSteps = [1, 2, 5, 10, 15, 30, 60, 120];
    const tickStep = niceSteps.find((s) => s >= rawStep) || 60;

    const firstTick = Math.ceil(startSec / tickStep) * tickStep;
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;

    for (let t = firstTick; t <= endSec; t += tickStep) {
      const x = ((t - startSec) / visibleSec) * width;
      ctx.beginPath();
      ctx.moveTo(x, height - 10);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillText(formatDisplayTime(t), x + 4, height - 12);
    }

    // Playhead triangle
    const px = ((currentTime - startSec) / visibleSec) * width;
    if (px >= -4 && px <= width + 4) {
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 9);
      ctx.closePath();
      ctx.fill();
    }
  }, [duration, currentTime, viewStart, viewEnd, loopEnabled, loopStart, loopEnd, size]);

  const timeFromPointer = (e) => {
    if (!wrapRef.current || duration <= 0) return 0;
    const rect = wrapRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return (viewStart + frac * (viewEnd - viewStart)) * duration;
  };

  return (
    <div
      ref={wrapRef}
      className="ruler-canvas-wrap"
      title="Click to seek • Drag across ruler to set A/B loop region"
      onPointerDown={(e) => {
        const t = timeFromPointer(e);
        dragOriginRef.current = t;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (dragOriginRef.current === null) return;
        const t = timeFromPointer(e);
        if (Math.abs(t - dragOriginRef.current) > 0.4) {
          onSetLoopRange(Math.min(dragOriginRef.current, t), Math.max(dragOriginRef.current, t), true);
        }
      }}
      onPointerUp={(e) => {
        if (dragOriginRef.current === null) return;
        const t = timeFromPointer(e);
        if (Math.abs(t - dragOriginRef.current) <= 0.4) {
          onSeek(t);
        }
        dragOriginRef.current = null;
      }}
    >
      <canvas ref={canvasRef} />
    </div>
  );
}

export default function TimelineEditor({
  metadata,
  hasAudio,
  stemPeaks,
  stemStates,
  stemLevels,
  duration,
  currentTime,
  loopEnabled,
  loopStart,
  loopEnd,
  isSeparating,
  separationProgress,
  separationPhase,
  engine,
  onToggleMute,
  onToggleSolo,
  onVolumeChange,
  onPanChange,
  onResetAllMix,
  onDownloadStem,
  onSeek,
  onSetLoopRange,
  onClearLoop,
  onReseparate,
  onUploadFile,
  onLoadDemo,
}) {
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState(0); // 0 .. (1 - 1/zoom)
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const viewSpan = 1 / zoom;
  const maxOffset = Math.max(0, 1 - viewSpan);
  const viewStart = Math.min(panOffset, maxOffset);
  const viewEnd = viewStart + viewSpan;

  const anySolo = Object.values(stemStates).some((s) => s.solo);

  const handleZoomChange = (nextZoom) => {
    const clamped = Math.max(1, Math.min(8, nextZoom));
    const center = duration > 0 ? currentTime / duration : viewStart + viewSpan / 2;
    const nextSpan = 1 / clamped;
    const nextStart = Math.max(0, Math.min(1 - nextSpan, center - nextSpan / 2));
    setZoom(clamped);
    setPanOffset(nextStart);
  };

  if (!hasAudio && !isSeparating) {
    return (
      <section className="timeline-pane">
        <div className="empty-studio">
          <div
            className={`dropzone-card ${isDraggingFile ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingFile(true);
            }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFile(false);
              const file = e.dataTransfer.files?.[0];
              if (file) onUploadFile(file);
            }}
          >
            <div className="brand-icon" style={{ width: 52, height: 52, borderRadius: 14 }}>
              <Music size={24} />
            </div>
            <h2 style={{ margin: 0, fontSize: 20 }}>Drop an MP3 / Audio file or paste a YouTube link</h2>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', maxWidth: 420, lineHeight: 1.55 }}>
              StemLab splits audio into <strong>Vocals, Drums, Bass &amp; Other</strong> stems in an interactive
              multi-track DAW timeline with live Mute, Solo, Volume, Pan &amp; synced lyrics.
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
              <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
                <Upload size={15} />
                Choose Audio File
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg,.aac,.webm"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onUploadFile(f);
                  }}
                />
              </label>
              <button type="button" className="btn btn-secondary" onClick={onLoadDemo}>
                Load Interactive Demo Track
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="timeline-pane">
      {metadata && (
        <div className="track-meta-banner">
          <div className="track-meta-left">
            <div className="track-cover">
              {metadata.coverUrl ? (
                <img src={metadata.coverUrl} alt={metadata.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <Music size={18} color="#64748b" />
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="track-title">{metadata.title || 'Untitled Track'}</div>
              <div className="track-artist">
                <span>{metadata.artist || 'Unknown Artist'}</span>
                <span className="badge">{engine === 'demucs' ? 'AI HTDemucs' : 'Spectral DSP'}</span>
                {loopEnabled && (
                  <button
                    type="button"
                    className="badge badge-ok"
                    onClick={onClearLoop}
                    title="Click to clear A/B loop selection"
                  >
                    <Repeat size={11} />
                    Loop {formatDisplayTime(loopStart)}–{formatDisplayTime(loopEnd)} ×
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="timeline-toolbar">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => handleZoomChange(zoom / 1.5)}
              disabled={zoom <= 1}
              title="Zoom Out Timeline"
            >
              <ZoomOut size={15} />
            </button>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
              {zoom.toFixed(1)}x
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => handleZoomChange(zoom * 1.5)}
              disabled={zoom >= 8}
              title="Zoom In Timeline"
            >
              <ZoomIn size={15} />
            </button>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={onResetAllMix}
              title="Reset Mute, Solo, Volume & Pan on all stems"
            >
              Reset Mix
            </button>

            {hasAudio && !isSeparating && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onReseparate}
                title={`Re-split stems using ${engine === 'demucs' ? 'AI HTDemucs' : 'Fast DSP'}`}
              >
                <RefreshCw size={13} />
                Re-split
              </button>
            )}
          </div>
        </div>
      )}

      {isSeparating && (
        <div className="processing-bar">
          <span style={{ fontWeight: 600, color: '#7dd3fc' }}>
            {separationPhase || 'Separating audio stems...'}
          </span>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${Math.round((separationProgress || 0.05) * 100)}%` }}
            />
          </div>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
            {Math.round((separationProgress || 0) * 100)}%
          </span>
        </div>
      )}

      {zoom > 1 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '5px 16px',
            background: '#0d111a',
            borderBottom: '1px solid var(--border)',
            fontSize: 11,
            color: 'var(--text-muted)',
          }}
        >
          <span>Timeline Scroll:</span>
          <input
            type="range"
            min={0}
            max={maxOffset}
            step={0.002}
            value={viewStart}
            onChange={(e) => setPanOffset(Number(e.target.value))}
            style={{ flex: 1, accentColor: 'var(--accent)', height: 4 }}
          />
          <span>
            {formatDisplayTime(viewStart * duration)} – {formatDisplayTime(viewEnd * duration)}
          </span>
        </div>
      )}

      <div className="tracks-scroll-area">
        <div className="timeline-ruler-row">
          <div className="ruler-corner">
            <span>4 Stem Channels</span>
            <span>M / S</span>
          </div>
          <RulerCanvas
            duration={duration}
            currentTime={currentTime}
            viewStart={viewStart}
            viewEnd={viewEnd}
            loopEnabled={loopEnabled}
            loopStart={loopStart}
            loopEnd={loopEnd}
            onSeek={onSeek}
            onSetLoopRange={onSetLoopRange}
          />
        </div>

        {STEM_META.map(({ key, label, subtitle, color, Icon }) => {
          const st = stemStates[key] || { volume: 1, muted: false, solo: false, pan: 0 };
          const isAudible = anySolo ? st.solo && !st.muted : !st.muted;
          const level = isAudible ? stemLevels[key] || 0 : 0;

          return (
            <div key={key} className={`stem-row ${!isAudible ? 'is-muted' : ''}`}>
              <div className="stem-controls">
                <div className="stem-accent-bar" style={{ background: color }} />

                <div className="stem-header">
                  <div className="stem-title-group">
                    <Icon size={15} color={color} />
                    <div>
                      <div>{label}</div>
                      <div style={{ fontSize: 10.5, fontWeight: 400, color: 'var(--text-muted)' }}>{subtitle}</div>
                    </div>
                  </div>

                  <div className="stem-btn-group">
                    <button
                      type="button"
                      className={`ms-btn ${st.muted ? 'mute-active' : ''}`}
                      onClick={() => onToggleMute(key)}
                      title={`Mute ${label}`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      className={`ms-btn ${st.solo ? 'solo-active' : ''}`}
                      onClick={() => onToggleSolo(key)}
                      title={`Solo ${label}`}
                    >
                      S
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ padding: 4, borderRadius: 5 }}
                      onClick={() => onDownloadStem(key)}
                      title={`Download ${label} stem (.wav)`}
                      disabled={!hasAudio}
                    >
                      <Download size={13} />
                    </button>
                  </div>
                </div>

                <div className="stem-sliders">
                  <div className="slider-row">
                    <span style={{ width: 28 }}>Vol</span>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.01}
                      value={st.volume}
                      onChange={(e) => onVolumeChange(key, Number(e.target.value))}
                      onDoubleClick={() => onVolumeChange(key, 1)}
                      style={{ accentColor: color }}
                      title="Volume (double-click to reset to 100%)"
                    />
                    <span style={{ width: 36, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                      {Math.round(st.volume * 100)}%
                    </span>
                  </div>

                  <div className="slider-row">
                    <span style={{ width: 28 }}>Pan</span>
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={st.pan}
                      onChange={(e) => onPanChange(key, Number(e.target.value))}
                      onDoubleClick={() => onPanChange(key, 0)}
                      style={{ accentColor: '#94a3b8' }}
                      title="Stereo Pan (double-click to center)"
                    />
                    <span style={{ width: 36, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                      {st.pan === 0 ? 'C' : st.pan < 0 ? `L${Math.round(-st.pan * 100)}` : `R${Math.round(st.pan * 100)}`}
                    </span>
                  </div>

                  <div className="vu-bar-bg">
                    <div
                      className="vu-bar-fill"
                      style={{
                        width: `${Math.round(level * 100)}%`,
                        background: level > 0.88 ? '#ef4444' : color,
                      }}
                    />
                  </div>
                </div>
              </div>

              <WaveformCanvas
                peaks={stemPeaks?.[key]}
                color={color}
                duration={duration}
                currentTime={currentTime}
                viewStart={viewStart}
                viewEnd={viewEnd}
                dimmed={!isAudible}
                loopEnabled={loopEnabled}
                loopStart={loopStart}
                loopEnd={loopEnd}
                onSeek={onSeek}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
