import React, { useEffect, useRef, useState } from 'react';
import { Download, Music2, Sparkles, Wand2 } from 'lucide-react';

export default function MidiTuneTrack({
  notes,
  keyLabel,
  mode, // 'exact' | 'inspire'
  tone,
  midiState,
  level,
  anySolo,
  duration,
  currentTime,
  viewStart,
  viewEnd,
  loopEnabled,
  loopStart,
  loopEnd,
  onToggleMute,
  onToggleSolo,
  onVolumeChange,
  onToneChange,
  onExtractExact,
  onGenerateInspiration,
  onDownloadMidi,
  onSeek,
}) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [size, setSize] = useState({ width: 600, height: 84 });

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

  const isAudible = anySolo ? midiState.solo && !midiState.muted : !midiState.muted;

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

    // Subtle piano-roll horizontal octave grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let row = 1; row < 5; row++) {
      const y = (row / 5) * height;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    const span = Math.max(0.0001, viewEnd - viewStart);
    if (loopEnabled && duration > 0 && loopEnd > loopStart) {
      const lx1 = ((loopStart / duration - viewStart) / span) * width;
      const lx2 = ((loopEnd / duration - viewStart) / span) * width;
      if (lx2 >= 0 && lx1 <= width) {
        ctx.fillStyle = 'rgba(48, 209, 88, 0.08)';
        ctx.fillRect(Math.max(0, lx1), 0, Math.min(width, lx2) - Math.max(0, lx1), height);
      }
    }

    if (notes && notes.length > 0 && duration > 0) {
      let minMidi = 48;
      let maxMidi = 76;
      for (const n of notes) {
        if (n.midi < minMidi) minMidi = n.midi;
        if (n.midi > maxMidi) maxMidi = n.midi;
      }
      const midiSpan = Math.max(12, maxMidi - minMidi + 4);
      const padY = 8;
      const usableH = Math.max(24, height - padY * 2);

      for (const n of notes) {
        const f1 = n.startTime / duration;
        const f2 = n.endTime / duration;
        const x1 = ((f1 - viewStart) / span) * width;
        const x2 = ((f2 - viewStart) / span) * width;
        if (x2 < 0 || x1 > width) continue;

        const normPitch = (n.midi - minMidi + 2) / midiSpan;
        const y = padY + (1 - Math.max(0, Math.min(1, normPitch))) * usableH;
        const barW = Math.max(4, x2 - x1 - 1);
        const barH = 8;
        const isActive = currentTime >= n.startTime && currentTime <= n.endTime;

        ctx.fillStyle = !isAudible
          ? 'rgba(148, 163, 184, 0.25)'
          : isActive
          ? '#6ee7b7'
          : mode === 'inspire'
          ? '#bf5af2'
          : '#30d158';

        ctx.beginPath();
        ctx.roundRect(x1, y - barH / 2, barW, barH, 3);
        ctx.fill();

        if (barW > 22) {
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.font = '9px Inter, sans-serif';
          ctx.fillText(n.noteName, x1 + 3, y + 3);
        }
      }
    } else {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.font = '12px Inter, sans-serif';
      ctx.fillText(
        'Click "Extract" to convert audible stems into a MIDI tune, or "Inspire" for an AI motif variation',
        14,
        height / 2 + 4
      );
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
  }, [notes, mode, isAudible, duration, currentTime, viewStart, viewEnd, loopEnabled, loopStart, loopEnd, size]);

  const timeFromPointer = (e) => {
    if (!wrapRef.current || duration <= 0) return 0;
    const rect = wrapRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return Math.max(0, Math.min(duration, (viewStart + frac * (viewEnd - viewStart)) * duration));
  };

  return (
    <div className={`stem-row midi-row ${!isAudible ? 'is-muted' : ''}`}>
      <div className="stem-controls">
        <div
          className="stem-accent-bar"
          style={{ background: mode === 'inspire' ? '#bf5af2' : '#30d158' }}
        />

        <div className="stem-header">
          <div className="stem-title-group">
            <Music2 size={14} color={mode === 'inspire' ? '#bf5af2' : '#30d158'} />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span>{mode === 'inspire' ? 'AI Inspire Tune' : 'MIDI Tune'}</span>
                {keyLabel && notes?.length > 0 && (
                  <span className="badge" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                    {keyLabel}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-muted)' }}>
                {notes?.length ? `${notes.length} notes from selection` : 'Extract from audible stems'}
              </div>
            </div>
          </div>

          <div className="stem-btn-group">
            <button
              type="button"
              className={`ms-btn ${midiState.muted ? 'mute-active' : ''}`}
              onClick={onToggleMute}
              title="Mute MIDI Tune track"
            >
              M
            </button>
            <button
              type="button"
              className={`ms-btn ${midiState.solo ? 'solo-active' : ''}`}
              onClick={onToggleSolo}
              title="Solo MIDI Tune track"
            >
              S
            </button>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: 4, borderRadius: 5 }}
              onClick={onDownloadMidi}
              disabled={!notes || notes.length === 0}
              title="Download Standard MIDI (.mid)"
            >
              <Download size={13} />
            </button>
          </div>
        </div>

        <div className="stem-sliders">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className={`btn ${mode === 'exact' && notes?.length ? 'btn-active' : 'btn-secondary'}`}
              style={{ padding: '3px 7px', fontSize: 10.5, flex: 1 }}
              onClick={onExtractExact}
              title="Extract simplified MIDI melody from currently audible stems"
            >
              <Wand2 size={11} />
              Extract
            </button>
            <button
              type="button"
              className={`btn ${mode === 'inspire' && notes?.length ? 'btn-active' : 'btn-secondary'}`}
              style={{ padding: '3px 7px', fontSize: 10.5, flex: 1 }}
              onClick={onGenerateInspiration}
              title="Generate AI Inspiration tune variation locked to song key"
            >
              <Sparkles size={11} />
              Inspire
            </button>
            <select
              value={tone}
              onChange={(e) => onToneChange(e.target.value)}
              style={{
                background: 'var(--bg-app)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '3px 5px',
                fontSize: 10.5,
              }}
              title="MIDI Synthesizer Tone"
            >
              <option value="bell">Bell</option>
              <option value="musicbox">Music Box</option>
              <option value="rhodes">Rhodes</option>
              <option value="sine">Pure Sine</option>
              <option value="chiptune">8-Bit</option>
            </select>
          </div>

          <div className="slider-row">
            <span style={{ width: 24 }}>Vol</span>
            <input
              type="range"
              min={0}
              max={1.25}
              step={0.01}
              value={midiState.volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              style={{ accentColor: mode === 'inspire' ? '#bf5af2' : '#30d158' }}
            />
            <span style={{ width: 34, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
              {Math.round(midiState.volume * 100)}%
            </span>
          </div>

          <div className="vu-bar-bg">
            <div
              className="vu-bar-fill"
              style={{
                width: `${Math.round((isAudible ? level || 0 : 0) * 100)}%`,
                background: mode === 'inspire' ? '#bf5af2' : '#30d158',
              }}
            />
          </div>
        </div>
      </div>

      <div
        ref={wrapRef}
        className="stem-waveform-wrap"
        onPointerDown={(e) => onSeek(timeFromPointer(e))}
      >
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}
