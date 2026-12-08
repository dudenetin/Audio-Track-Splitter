import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Drum,
  Guitar,
  Mic2,
  Music,
  Piano,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Sparkles,
  Upload,
  VolumeX,
  Waves,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import MidiTuneTrack from './MidiTuneTrack.jsx';
import { formatDisplayTime } from '../utils/lrcParser.js';

export const STEM_META_CATALOG = {
  vocals: { key: 'vocals', label: 'Vocals', subtitle: 'Lead & studio voice', color: '#ff375f', Icon: Mic2 },
  drums: { key: 'drums', label: 'Drums', subtitle: 'Kick, snare & hats', color: '#ff9f0a', Icon: Drum },
  bass: { key: 'bass', label: 'Bass', subtitle: 'Sub & bassline', color: '#32ade6', Icon: Waves },
  piano: { key: 'piano', label: 'Piano / Keys', subtitle: 'Chords & keys', color: '#64d2ff', Icon: Piano },
  guitar: { key: 'guitar', label: 'Guitar', subtitle: 'Plucks & riffs', color: '#bf5af2', Icon: Guitar },
  other: { key: 'other', label: 'Other', subtitle: 'Pads & instruments', color: '#5e5ce6', Icon: Sparkles },
  noise: { key: 'noise', label: 'Noise / Hiss', subtitle: 'Removed by default', color: '#8e8e93', Icon: VolumeX },
};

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
  const [size, setSize] = useState({ width: 600, height: 80 });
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

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    const span = Math.max(0.0001, viewEnd - viewStart);
    if (loopEnabled && duration > 0 && loopEnd > loopStart) {
      const lx1 = ((loopStart / duration - viewStart) / span) * width;
      const lx2 = ((loopEnd / duration - viewStart) / span) * width;
      if (lx2 >= 0 && lx1 <= width) {
        ctx.fillStyle = 'rgba(10, 132, 255, 0.14)';
        ctx.fillRect(Math.max(0, lx1), 0, Math.min(width, lx2) - Math.max(0, lx1), height);
      }
    }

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
          ? 'rgba(142, 142, 147, 0.25)'
          : isPlayed
          ? color
          : `${color}5c`;

        ctx.fillRect(i * stepPx, midY - barH, barW, barH * 2);
      }
    }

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
    return Math.max(0, Math.min(duration, (viewStart + frac * (viewEnd - viewStart)) * duration));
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
  const [size, setSize] = useState({ width: 600, height: 28 });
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

    if (loopEnabled && loopEnd > loopStart) {
      const lx1 = ((loopStart / duration - viewStart) / span) * width;
      const lx2 = ((loopEnd / duration - viewStart) / span) * width;
      ctx.fillStyle = 'rgba(10, 132, 255, 0.35)';
      ctx.fillRect(Math.max(0, lx1), 0, Math.min(width, lx2) - Math.max(0, lx1), 6);
    }

    const targetTicks = Math.max(4, Math.floor(width / 90));
    const rawStep = visibleSec / targetTicks;
    const niceSteps = [1, 2, 5, 10, 15, 30, 60, 120];
    const tickStep = niceSteps.find((s) => s >= rawStep) || 60;

    const firstTick = Math.ceil(startSec / tickStep) * tickStep;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;

    for (let t = firstTick; t <= endSec; t += tickStep) {
      const x = ((t - startSec) / visibleSec) * width;
      ctx.beginPath();
      ctx.moveTo(x, height - 9);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillText(formatDisplayTime(t), x + 4, height - 11);
    }

    const px = ((currentTime - startSec) / visibleSec) * width;
    if (px >= -4 && px <= width + 4) {
      ctx.fillStyle = '#0a84ff';
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 8);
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
  activeStemKeys,
  stemPeaks,
  stemStates,
  stemLevels,
  studioVoiceEnabled,
  onToggleStudioVoice,
  midiNotes,
  midiKeyLabel,
  midiMode,
  midiTone,
  midiState,
  onToggleMidiMute,
  onToggleMidiSolo,
  onMidiVolumeChange,
  onMidiToneChange,
  onExtractMidiExact,
  onGenerateMidiInspire,
  onDownloadMidi,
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
  const [panOffset, setPanOffset] = useState(0);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const viewSpan = 1 / zoom;
  const maxOffset = Math.max(0, 1 - viewSpan);
  const viewStart = Math.min(panOffset, maxOffset);
  const viewEnd = viewStart + viewSpan;

  const anySolo =
    activeStemKeys.some((k) => stemStates[k]?.solo) || Boolean(midiState?.solo);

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
            <div className="brand-icon" style={{ width: 56, height: 56, borderRadius: 16 }}>
              <Music size={26} />
            </div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '-0.02em' }}>
              Drop an audio track or paste a YouTube link
            </h2>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', maxWidth: 440, lineHeight: 1.55 }}>
              Split songs into <strong>4 or 6 stems</strong> with automatic <strong>Noise Removal</strong>,
              <strong> Studio Voice Clarity</strong>, <strong>MIDI / Inspiration Tune</strong> extraction, and synced lyrics.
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
                Load Demo Track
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
                <Music size={18} color="#94a3b8" />
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="track-title">{metadata.title || 'Untitled Track'}</div>
              <div className="track-artist">
                <span>{metadata.artist || 'Unknown Artist'}</span>
                <span className="badge">{engine === 'demucs' ? 'AI Engine' : 'Quick'}</span>
                <span className="badge badge-ok">Noise Removed</span>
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
              <ZoomOut size={14} />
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
              <ZoomIn size={14} />
            </button>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={onResetAllMix}
              title="Reset Mute, Solo, Volume & Pan (keeps Noise muted)"
            >
              Reset Mix
            </button>

            {hasAudio && !isSeparating && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onReseparate}
                title="Re-split audio with current Stem Count & Engine"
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
        <div className="zoom-scroll-bar">
          <span>Pan:</span>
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
            <span>{activeStemKeys.length} Tracks + Tune</span>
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

        {activeStemKeys.map((key) => {
          const meta = STEM_META_CATALOG[key];
          if (!meta) return null;
          const { label, subtitle, color, Icon } = meta;
          const st = stemStates[key] || { volume: 1, muted: false, solo: false, pan: 0 };
          const isAudible = anySolo ? st.solo && !st.muted : !st.muted;
          const level = isAudible ? stemLevels[key] || 0 : 0;

          return (
            <div key={key} className={`stem-row ${!isAudible ? 'is-muted' : ''}`}>
              <div className="stem-controls">
                <div className="stem-accent-bar" style={{ background: color }} />

                <div className="stem-header">
                  <div className="stem-title-group">
                    <Icon size={14} color={color} />
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span>{label}</span>
                        {key === 'vocals' && (
                          <button
                            type="button"
                            className={`voice-pill ${studioVoiceEnabled ? 'active' : ''}`}
                            onClick={onToggleStudioVoice}
                            title="Adobe-style Studio Voice clarity EQ & compression"
                          >
                            <ShieldCheck size={10} />
                            Studio
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-muted)' }}>
                        {subtitle}
                      </div>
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
                      title={`Download ${label} stem`}
                      disabled={!hasAudio}
                    >
                      <Download size={13} />
                    </button>
                  </div>
                </div>

                <div className="stem-sliders">
                  <div className="slider-row">
                    <span style={{ width: 24 }}>Vol</span>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.01}
                      value={st.volume}
                      onChange={(e) => onVolumeChange(key, Number(e.target.value))}
                      onDoubleClick={() => onVolumeChange(key, 1)}
                      style={{ accentColor: color }}
                      title="Volume (double-click to reset)"
                    />
                    <span style={{ width: 34, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                      {Math.round(st.volume * 100)}%
                    </span>
                  </div>

                  <div className="slider-row">
                    <span style={{ width: 24 }}>Pan</span>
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
                    <span style={{ width: 34, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                      {st.pan === 0 ? 'C' : st.pan < 0 ? `L${Math.round(-st.pan * 100)}` : `R${Math.round(st.pan * 100)}`}
                    </span>
                  </div>

                  <div className="vu-bar-bg">
                    <div
                      className="vu-bar-fill"
                      style={{
                        width: `${Math.round(level * 100)}%`,
                        background: level > 0.88 ? '#ff453a' : color,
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

        {hasAudio && (
          <MidiTuneTrack
            notes={midiNotes}
            keyLabel={midiKeyLabel}
            mode={midiMode}
            tone={midiTone}
            midiState={midiState}
            level={stemLevels.midi}
            anySolo={anySolo}
            duration={duration}
            currentTime={currentTime}
            viewStart={viewStart}
            viewEnd={viewEnd}
            loopEnabled={loopEnabled}
            loopStart={loopStart}
            loopEnd={loopEnd}
            onToggleMute={onToggleMidiMute}
            onToggleSolo={onToggleMidiSolo}
            onVolumeChange={onMidiVolumeChange}
            onToneChange={onMidiToneChange}
            onExtractExact={onExtractMidiExact}
            onGenerateInspiration={onGenerateMidiInspire}
            onDownloadMidi={onDownloadMidi}
            onSeek={onSeek}
          />
        )}
      </div>
    </section>
  );
}
