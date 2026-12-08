import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  Check,
  Clock,
  Download,
  Edit3,
  Mic,
  MicOff,
  PanelRightClose,
  Search,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  exportToLrc,
  formatDisplayTime,
  formatTimeTag,
  parseAnyLyricsInput,
} from '../utils/lrcParser.js';
import { triggerBlobDownload } from '../utils/wavEncoder.js';

const SOURCE_LABELS = {
  'youtube-captions': 'YouTube Captions',
  'lrclib-synced': 'LRCLIB Synced',
  'lrclib-plain': 'LRCLIB Plain',
  'embedded-id3-synced': 'ID3 Embedded Synced',
  'embedded-id3-plain': 'ID3 Embedded Plain',
  'whisper-ai': 'Whisper AI Transcribed',
  'tap-synced': 'Tap-Synced',
  'custom-lrc': 'Custom LRC',
  demo: 'Demo Synced',
  none: 'No Lyrics Loaded',
};

export default function LyricsPanel({
  metadata,
  lyrics,
  lyricsCandidates,
  searchNotice,
  currentTime,
  hasAudio,
  vocalsMuted,
  vocalsSolo,
  isTranscribing,
  transcribeProgress,
  transcribeStatus,
  onToggleKaraoke,
  onToggleSoloVocals,
  onSeek,
  onSearchLyrics,
  onSelectLyrics,
  onRunWhisper,
  onUpdateLyricsLines,
  onCollapse,
}) {
  const [offsetSec, setOffsetSec] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState(null); // null | 'search' | 'edit' | 'tapsync'
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [tapIndex, setTapIndex] = useState(0);

  const listRef = useRef(null);
  const activeLineRef = useRef(null);
  const programmaticScrollRef = useRef(false);

  // Reset offset & search text when track changes
  useEffect(() => {
    setOffsetSec(0);
    setAutoFollow(true);
    setTapIndex(0);
    setHasSearched(false);
    setSearchQuery([metadata?.artist, metadata?.title].filter(Boolean).join(' '));
  }, [metadata?.title, metadata?.artist]);

  const lines = lyrics?.lines || [];
  const isSynced = Boolean(lyrics?.isSynced && lines.some((l) => l.time !== null && l.time !== undefined));

  const adjustedTime = Math.max(0, currentTime - offsetSec);

  const activeIndex = useMemo(() => {
    if (!isSynced || lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].time;
      if (t !== null && t !== undefined && adjustedTime >= t) {
        idx = i;
      } else if (t !== null && t > adjustedTime) {
        break;
      }
    }
    return idx;
  }, [isSynced, lines, adjustedTime]);

  useEffect(() => {
    if (!autoFollow || activeIndex < 0 || !activeLineRef.current || !listRef.current) return;
    programmaticScrollRef.current = true;
    activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 350);
    return () => clearTimeout(timer);
  }, [activeIndex, autoFollow]);

  const handleManualScroll = () => {
    if (!programmaticScrollRef.current && isSynced) {
      setAutoFollow(false);
    }
  };

  const handleSearchSubmit = async (e) => {
    e.preventDefault();
    if (!searchQuery.trim() || searching) return;
    setSearching(true);
    setHasSearched(true);
    try {
      await onSearchLyrics(searchQuery.trim());
    } finally {
      setSearching(false);
    }
  };

  const openEditor = () => {
    if (isSynced) {
      setEditDraft(exportToLrc(lines, {}));
    } else {
      setEditDraft(lines.map((l) => l.text).join('\n'));
    }
    setActiveDrawer(activeDrawer === 'edit' ? null : 'edit');
  };

  const handleApplyEdit = () => {
    const parsed = parseAnyLyricsInput(editDraft);
    onUpdateLyricsLines(parsed.lines, parsed.isSynced, parsed.isSynced ? 'custom-lrc' : 'lrclib-plain');
    setActiveDrawer(null);
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseAnyLyricsInput(text);
    onUpdateLyricsLines(parsed.lines, parsed.isSynced, parsed.isSynced ? 'custom-lrc' : 'lrclib-plain');
    e.target.value = '';
    setActiveDrawer(null);
  };

  const handleExportLrc = () => {
    const shifted = lines.map((l) =>
      l.time != null ? { ...l, time: Math.max(0, l.time + offsetSec) } : l
    );
    const lrc = exportToLrc(shifted, metadata || {});
    if (!lrc.trim()) return;
    const safeTitle = (metadata?.title || 'lyrics').replace(/[<>:"/\\|?*]+/g, '_');
    triggerBlobDownload(new Blob([lrc], { type: 'text/plain;charset=utf-8' }), `${safeTitle}.lrc`);
  };

  const handleTapStamp = () => {
    if (lines.length === 0 || tapIndex >= lines.length) return;
    const stamped = lines.map((l, idx) => {
      if (idx === tapIndex) {
        return { ...l, time: Number(currentTime.toFixed(3)), endTime: Number((currentTime + 4).toFixed(3)) };
      }
      return l;
    });
    // Update previous line endTime
    if (tapIndex > 0 && stamped[tapIndex - 1].time != null) {
      stamped[tapIndex - 1] = { ...stamped[tapIndex - 1], endTime: Number(currentTime.toFixed(3)) };
    }
    onUpdateLyricsLines(stamped, true, 'tap-synced');
    setTapIndex(Math.min(lines.length, tapIndex + 1));
  };

  return (
    <aside className="lyrics-pane">
      <div className="lyrics-header">
        <div className="lyrics-title-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlignLeft size={16} color="var(--stem-vocals)" />
            <span style={{ fontWeight: 700, fontSize: 14 }}>Synced Lyrics</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`badge ${isSynced ? 'badge-ok' : 'badge-warn'}`}>
              {SOURCE_LABELS[lyrics?.source] || 'Lyrics'}
            </span>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: 4, borderRadius: 8 }}
              onClick={onCollapse}
              title="Collapse Synced Lyrics Panel"
            >
              <PanelRightClose size={15} />
            </button>
          </div>
        </div>

        <div className="lyrics-actions">
          <button
            type="button"
            className={`btn ${vocalsMuted ? 'btn-active' : 'btn-secondary'}`}
            style={{ padding: '5px 9px', fontSize: 11.5 }}
            disabled={!hasAudio}
            onClick={onToggleKaraoke}
            title="Mute Vocals stem for Karaoke singing"
          >
            <MicOff size={13} />
            Karaoke
          </button>
          <button
            type="button"
            className={`btn ${vocalsSolo ? 'btn-active' : 'btn-secondary'}`}
            style={{ padding: '5px 9px', fontSize: 11.5 }}
            disabled={!hasAudio}
            onClick={onToggleSoloVocals}
            title="Solo Vocals stem"
          >
            <Mic size={13} />
            Vocals Only
          </button>
          <button
            type="button"
            className={`btn ${activeDrawer === 'search' ? 'btn-active' : 'btn-secondary'}`}
            style={{ padding: '5px 9px', fontSize: 11.5 }}
            onClick={() => setActiveDrawer(activeDrawer === 'search' ? null : 'search')}
            title="Search synced lyrics database (LRCLIB)"
          >
            <Search size={13} />
            Search
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '5px 9px', fontSize: 11.5 }}
            disabled={!hasAudio || isTranscribing}
            onClick={onRunWhisper}
            title="Transcribe vocals locally using Whisper AI"
          >
            <Sparkles size={13} />
            {isTranscribing ? 'Transcribing...' : 'AI Transcribe'}
          </button>
          {!isSynced && lines.length > 0 && (
            <button
              type="button"
              className={`btn ${activeDrawer === 'tapsync' ? 'btn-active' : 'btn-secondary'}`}
              style={{ padding: '5px 9px', fontSize: 11.5 }}
              disabled={!hasAudio}
              onClick={() => {
                setTapIndex(0);
                setActiveDrawer(activeDrawer === 'tapsync' ? null : 'tapsync');
              }}
              title="Tap timestamps as audio plays"
            >
              <Wand2 size={13} />
              Tap-Sync
            </button>
          )}
          <button
            type="button"
            className={`btn ${activeDrawer === 'edit' ? 'btn-active' : 'btn-secondary'}`}
            style={{ padding: '5px 9px', fontSize: 11.5 }}
            onClick={openEditor}
            title="Edit or paste .lrc / .srt / plain lyrics"
          >
            <Edit3 size={13} />
            Edit
          </button>
          {isSynced && (
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: '5px 8px', fontSize: 11.5 }}
              onClick={handleExportLrc}
              title="Download .lrc file"
            >
              <Download size={13} />
              .LRC
            </button>
          )}
        </div>
      </div>

      {isTranscribing && (
        <div className="processing-bar" style={{ padding: '8px 14px' }}>
          <span style={{ fontSize: 11.5, color: '#7dd3fc' }}>{transcribeStatus || 'Running Whisper AI...'}</span>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${Math.round((transcribeProgress || 0.1) * 100)}%` }} />
          </div>
        </div>
      )}

      {activeDrawer === 'search' && (
        <div className="lyrics-subdrawer">
          <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              className="yt-input"
              style={{
                background: 'var(--bg-app)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                fontSize: 12,
              }}
              placeholder="Artist and song title..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={searching} style={{ padding: '5px 10px' }}>
              {searching ? '...' : 'Find'}
            </button>
          </form>

          {searchNotice && (
            <div style={{ fontSize: 11.5, color: '#fcd34d', lineHeight: 1.4 }}>
              {searchNotice}
            </div>
          )}

          {lyricsCandidates?.length > 0 ? (
            lyricsCandidates.map((cand, i) => (
              <button
                key={cand.id || i}
                type="button"
                className="candidate-item"
                onClick={() => {
                  onSelectLyrics(cand);
                  setActiveDrawer(null);
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {cand.trackName || 'Unknown'} — {cand.artistName || 'Unknown'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {cand.duration ? formatDisplayTime(cand.duration) : ''} • {cand.lines?.length || 0} lines
                  </div>
                </div>
                <span className={`badge ${cand.isSynced ? 'badge-ok' : 'badge-warn'}`}>
                  {cand.isSynced ? 'Synced' : 'Plain'}
                </span>
              </button>
            ))
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {hasSearched
                ? searchNotice || `No lyrics found for "${searchQuery}". Try "Artist Song" or use AI Transcribe.`
                : 'Enter an artist & track title above to fetch lyrics (LRCLIB / Lyrics.ovh).'}
            </div>
          )}
        </div>
      )}

      {activeDrawer === 'edit' && (
        <div className="lyrics-subdrawer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>Paste LRC, SRT, or Plain Lyrics</span>
            <label className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: 11, cursor: 'pointer' }}>
              <Upload size={12} />
              Import File
              <input type="file" accept=".lrc,.srt,.txt" style={{ display: 'none' }} onChange={handleImportFile} />
            </label>
          </div>
          <textarea
            rows={7}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            placeholder="[00:12.50] Paste synced LRC lines or plain lyric lines..."
            style={{
              width: '100%',
              background: 'var(--bg-app)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: 8,
              fontSize: 12,
              fontFamily: 'var(--font-mono)',
              resize: 'vertical',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" className="btn btn-ghost" onClick={() => setActiveDrawer(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleApplyEdit}>
              <Check size={13} />
              Apply Lyrics
            </button>
          </div>
        </div>
      )}

      {activeDrawer === 'tapsync' && (
        <div className="lyrics-subdrawer">
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Play the track and click <strong>Stamp Line</strong> as each line starts ({tapIndex}/{lines.length}).
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#fff', flex: 1 }}>
              Next: {lines[tapIndex]?.text || 'All lines stamped!'}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={tapIndex >= lines.length}
              onClick={handleTapStamp}
            >
              Stamp @ {formatDisplayTime(currentTime)}
            </button>
          </div>
        </div>
      )}

      {isSynced && (
        <div className="lyrics-quick-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
            <Clock size={13} />
            <span>Sync Offset:</span>
            <button
              type="button"
              className="ms-btn"
              style={{ width: 28 }}
              onClick={() => setOffsetSec((v) => Number((v - 0.2).toFixed(1)))}
            >
              -0.2
            </button>
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: 42, textAlign: 'center', color: '#fff' }}>
              {offsetSec >= 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
            </span>
            <button
              type="button"
              className="ms-btn"
              style={{ width: 28 }}
              onClick={() => setOffsetSec((v) => Number((v + 0.2).toFixed(1)))}
            >
              +0.2
            </button>
          </div>

          {!autoFollow && (
            <button
              type="button"
              className="badge"
              onClick={() => setAutoFollow(true)}
            >
              Follow Playhead
            </button>
          )}
        </div>
      )}

      <div ref={listRef} className="lyrics-body" onScroll={handleManualScroll}>
        {lines.length === 0 ? (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: 40, padding: '0 14px' }}>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {hasAudio
                ? 'No synced lyrics matched automatically for this track.'
                : 'Load an MP3, YouTube video, or the Demo Track to view synced lyrics alongside playback.'}
            </p>
            {hasAudio && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onRunWhisper}
                  disabled={isTranscribing}
                >
                  <Sparkles size={14} />
                  Auto-Transcribe Vocals with Whisper AI
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveDrawer('search')}
                >
                  <Search size={14} />
                  Search LRCLIB by Song Title
                </button>
              </div>
            )}
          </div>
        ) : (
          lines.map((line, idx) => {
            const isActive = idx === activeIndex;
            const isPast = isSynced && activeIndex >= 0 && idx < activeIndex;
            return (
              <div
                key={line.id || idx}
                ref={isActive ? activeLineRef : null}
                className={`lyric-line ${isActive ? 'active' : ''} ${isPast ? 'past' : ''}`}
                onClick={() => {
                  if (line.time !== null && line.time !== undefined) {
                    onSeek(Math.max(0, line.time + offsetSec));
                    setAutoFollow(true);
                  }
                }}
                title={line.time != null ? `Click to jump to ${formatDisplayTime(line.time + offsetSec)}` : 'Unsynced lyric line'}
              >
                <span className="lyric-ts">
                  {line.time != null ? formatTimeTag(Math.max(0, line.time + offsetSec)).slice(1, -1) : '--:--'}
                </span>
                <span>{line.text}</span>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
