import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, AlignLeft, ChevronsLeft, X } from 'lucide-react';
import SourceInputBar from './components/SourceInputBar.jsx';
import TimelineEditor from './components/TimelineEditor.jsx';
import LyricsPanel from './components/LyricsPanel.jsx';
import TransportBar from './components/TransportBar.jsx';
import { StemPlayerEngine } from './audio/stemPlayerEngine.js';
import { runStemSeparation } from './audio/stemSeparator.js';
import { transcribeVocalsToLyrics } from './audio/whisperLyrics.js';
import {
  encodeNotesToMidiBlob,
  extractMidiFromSelection,
  generateInspirationTune,
} from './audio/midiExtractor.js';
import { DEMO_SYNCED_LYRICS, generateDemoAudioBuffer } from './utils/demoGenerator.js';
import {
  exportAudioInFormat,
  renderMixToWav,
  renderSingleStemToWav,
  triggerBlobDownload,
} from './utils/wavEncoder.js';

const STEM_KEYS_4 = ['vocals', 'drums', 'bass', 'other', 'noise'];
const STEM_KEYS_6 = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other', 'noise'];

function createDefaultStemStates() {
  return {
    vocals: { volume: 1, muted: false, solo: false, pan: 0 },
    drums: { volume: 1, muted: false, solo: false, pan: 0 },
    bass: { volume: 1, muted: false, solo: false, pan: 0 },
    piano: { volume: 1, muted: false, solo: false, pan: 0 },
    guitar: { volume: 1, muted: false, solo: false, pan: 0 },
    other: { volume: 1, muted: false, solo: false, pan: 0 },
    // Noise stem is muted by default for clean studio playback
    noise: { volume: 1, muted: true, solo: false, pan: 0 },
  };
}

export default function App() {
  const engineRef = useRef(null);
  const rawBufferRef = useRef(null);
  const stemBuffersRef = useRef({});

  const [engine, setEngine] = useState('dsp'); // 'dsp' (Quick) | 'demucs' (AI Engine)
  const [stemCount, setStemCount] = useState(4); // 4 | 6
  const [exportFormat, setExportFormat] = useState('mp3'); // 'mp3' | 'flac' | 'wav'
  const [studioVoiceEnabled, setStudioVoiceEnabled] = useState(true);

  const [metadata, setMetadata] = useState(null);
  const [hasAudio, setHasAudio] = useState(false);

  const [stemStates, setStemStates] = useState(createDefaultStemStates);
  const [stemPeaks, setStemPeaks] = useState({});
  const [stemLevels, setStemLevels] = useState({});

  // MIDI / AI Inspiration Tune state
  const [midiNotes, setMidiNotes] = useState([]);
  const [midiKeyLabel, setMidiKeyLabel] = useState('');
  const [midiMode, setMidiMode] = useState('exact'); // 'exact' | 'inspire'
  const [midiTone, setMidiTone] = useState('bell');
  const [midiState, setMidiState] = useState({ volume: 0.75, muted: false, solo: false });

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [masterVolume, setMasterVolume] = useState(1.0);

  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(0);

  const [isSeparating, setIsSeparating] = useState(false);
  const [separationProgress, setSeparationProgress] = useState(0);
  const [separationPhase, setSeparationPhase] = useState('');

  const [lyrics, setLyrics] = useState({ source: 'none', isSynced: false, lines: [], rawLrc: '' });
  const [lyricsCandidates, setLyricsCandidates] = useState([]);
  const [searchNotice, setSearchNotice] = useState('');
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcribeProgress, setTranscribeProgress] = useState(0);
  const [transcribeStatus, setTranscribeStatus] = useState('');

  const [lyricsCollapsed, setLyricsCollapsed] = useState(false);

  const [isExportingMix, setIsExportingMix] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const activeStemKeys = stemCount === 6 ? STEM_KEYS_6 : STEM_KEYS_4;

  // Initialize StemPlayerEngine once
  useEffect(() => {
    const player = new StemPlayerEngine({
      onTimeUpdate: (t) => setCurrentTime(t),
      onEnded: () => setIsPlaying(false),
      onLevels: (lvls) => setStemLevels(lvls),
    });
    engineRef.current = player;
    return () => {
      player.dispose();
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setStemStates(stemStates);
  }, [stemStates]);

  useEffect(() => {
    engineRef.current?.setStudioVoice(studioVoiceEnabled);
  }, [studioVoiceEnabled]);

  useEffect(() => {
    engineRef.current?.setMidiTrack(midiNotes, midiState, midiTone);
  }, [midiNotes, midiState, midiTone]);

  // Global keyboard shortcuts (Space = Play/Pause, Home = Rewind)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space' && hasAudio) {
        e.preventDefault();
        if (engineRef.current?.isPlaying) {
          engineRef.current.pause();
          setIsPlaying(false);
        } else {
          engineRef.current?.play().then(() => setIsPlaying(true));
        }
      } else if (e.code === 'Home' && hasAudio) {
        e.preventDefault();
        engineRef.current?.stop(true);
        setIsPlaying(false);
        setCurrentTime(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasAudio]);

  const processDecodedAudio = useCallback(
    async (audioBuffer, selectedEngine = engine, selectedStemCount = stemCount) => {
      const player = engineRef.current;
      const ctx = player.ensureContext();
      player.stop(true);
      setIsPlaying(false);
      rawBufferRef.current = audioBuffer;

      setIsSeparating(true);
      setSeparationProgress(0.04);
      setSeparationPhase(
        selectedEngine === 'demucs'
          ? 'Preparing AI Engine...'
          : `Splitting ${selectedStemCount} stems + isolating noise (Quick)...`
      );
      setErrorBanner('');

      try {
        const { stemBuffers, peaks } = await runStemSeparation({
          audioBuffer,
          audioCtx: ctx,
          engine: selectedEngine,
          stemCount: selectedStemCount,
          onProgress: (p, phase) => {
            if (typeof p === 'number') setSeparationProgress(p);
            if (phase) setSeparationPhase(phase);
          },
        });

        stemBuffersRef.current = stemBuffers;
        setStemPeaks(peaks);
        const initialStates = createDefaultStemStates();
        setStemStates(initialStates);

        // Auto-extract initial MIDI tune from Vocals (muted until user unmutes/solos or clicks Extract/Inspire)
        const { notes, keyInfo } = extractMidiFromSelection(
          { vocals: stemBuffers.vocals || audioBuffer },
          { vocals: { volume: 1, muted: false, solo: false } }
        );
        setMidiNotes(notes);
        setMidiKeyLabel(keyInfo?.label || '');
        setMidiMode('exact');
        setMidiState({ volume: 0.7, muted: true, solo: false });

        player.loadStems(stemBuffers);
        player.setStemStates(initialStates);
        player.setStudioVoice(studioVoiceEnabled);
        setDuration(audioBuffer.duration);
        setCurrentTime(0);
        setLoopEnabled(false);
        setLoopStart(0);
        setLoopEnd(audioBuffer.duration);
        setHasAudio(true);
      } catch (err) {
        console.error('Separation failed:', err);
        setErrorBanner(
          selectedEngine === 'demucs'
            ? `AI Engine unavailable (${err.message}). Switched to Quick Engine.`
            : `Stem separation failed: ${err.message}`
        );
        if (selectedEngine === 'demucs') {
          setEngine('dsp');
          const { stemBuffers, peaks } = await runStemSeparation({
            audioBuffer,
            audioCtx: ctx,
            engine: 'dsp',
            stemCount: selectedStemCount,
            onProgress: (p, phase) => {
              if (typeof p === 'number') setSeparationProgress(p);
              if (phase) setSeparationPhase(phase);
            },
          });
          stemBuffersRef.current = stemBuffers;
          setStemPeaks(peaks);
          const initialStates = createDefaultStemStates();
          setStemStates(initialStates);
          player.loadStems(stemBuffers);
          player.setStemStates(initialStates);
          setDuration(audioBuffer.duration);
          setCurrentTime(0);
          setLoopEnabled(false);
          setLoopStart(0);
          setLoopEnd(audioBuffer.duration);
          setHasAudio(true);
        }
      } finally {
        setIsSeparating(false);
      }
    },
    [engine, stemCount, studioVoiceEnabled]
  );

  const handleClearAll = () => {
    engineRef.current?.stop(true);
    rawBufferRef.current = null;
    stemBuffersRef.current = {};
    setIsPlaying(false);
    setHasAudio(false);
    setMetadata(null);
    setStemPeaks({});
    setStemLevels({});
    setStemStates(createDefaultStemStates());
    setMidiNotes([]);
    setMidiKeyLabel('');
    setCurrentTime(0);
    setDuration(0);
    setLoopEnabled(false);
    setLyrics({ source: 'none', isSynced: false, lines: [], rawLrc: '' });
    setLyricsCandidates([]);
    setSearchNotice('');
    setErrorBanner('');
  };

  const handleUploadFile = async (file) => {
    setErrorBanner('');
    setIsSeparating(true);
    setSeparationProgress(0.02);
    setSeparationPhase(`Decoding ${file.name}...`);

    try {
      const ctx = engineRef.current.ensureContext();
      const arrayBuf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));

      const baseName = file.name.replace(/\.[^/.]+$/, '');
      setMetadata({
        title: baseName,
        artist: 'Local Audio File',
        album: '',
        duration: decoded.duration,
        coverUrl: null,
      });
      setLyrics({ source: 'none', isSynced: false, lines: [], rawLrc: '' });
      setLyricsCandidates([]);
      setSearchNotice('');

      const formData = new FormData();
      formData.append('audio', file);
      const metaPromise = fetch('/api/upload', { method: 'POST', body: formData })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      const [, serverPayload] = await Promise.all([
        processDecodedAudio(decoded, engine, stemCount),
        metaPromise,
      ]);

      if (serverPayload) {
        if (serverPayload.metadata) setMetadata(serverPayload.metadata);
        if (serverPayload.lyrics) setLyrics(serverPayload.lyrics);
        if (serverPayload.lyricsCandidates) setLyricsCandidates(serverPayload.lyricsCandidates);
      }
    } catch (err) {
      setIsSeparating(false);
      setErrorBanner(`Could not decode audio file "${file.name}": ${err.message}`);
    }
  };

  const handleSubmitYouTube = async (url) => {
    setErrorBanner('');
    setIsSeparating(true);
    setSeparationProgress(0.05);
    setSeparationPhase('Extracting YouTube audio & timed captions...');

    try {
      const res = await fetch('/api/youtube', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to extract YouTube audio.');
      }

      setMetadata(data.metadata);
      setLyrics(data.lyrics || { source: 'none', isSynced: false, lines: [], rawLrc: '' });
      setLyricsCandidates(data.lyricsCandidates || []);
      setSearchNotice('');

      setSeparationProgress(0.25);
      setSeparationPhase('Decoding YouTube audio stream...');
      const audioRes = await fetch(data.audioUrl);
      if (!audioRes.ok) throw new Error('Failed to stream downloaded YouTube audio.');
      const arrayBuf = await audioRes.arrayBuffer();

      const ctx = engineRef.current.ensureContext();
      const decoded = await ctx.decodeAudioData(arrayBuf);
      await processDecodedAudio(decoded, engine, stemCount);
    } catch (err) {
      setIsSeparating(false);
      setErrorBanner(err.message || 'YouTube extraction failed.');
    }
  };

  const handleLoadDemo = async () => {
    setErrorBanner('');
    const ctx = engineRef.current.ensureContext();
    const demoBuf = generateDemoAudioBuffer(ctx);
    setMetadata({
      title: 'Midnight Studio Pulse (Interactive Demo)',
      artist: 'HoneyFa Synthesizer',
      album: 'Multi-Stem Showcase',
      duration: demoBuf.duration,
      coverUrl: null,
    });
    setLyrics({
      source: 'demo',
      isSynced: true,
      lines: DEMO_SYNCED_LYRICS,
      rawLrc: '',
    });
    setLyricsCandidates([]);
    setSearchNotice('');
    await processDecodedAudio(demoBuf, engine, stemCount);
  };

  const handleReseparate = async () => {
    if (!rawBufferRef.current || isSeparating) return;
    await processDecodedAudio(rawBufferRef.current, engine, stemCount);
  };

  const handleStemCountChange = async (nextCount) => {
    setStemCount(nextCount);
    if (rawBufferRef.current && !isSeparating) {
      await processDecodedAudio(rawBufferRef.current, engine, nextCount);
    }
  };

  // Mixer controls
  const handleToggleMute = (key) => {
    setStemStates((prev) => ({
      ...prev,
      [key]: { ...prev[key], muted: !prev[key].muted },
    }));
  };

  const handleToggleSolo = (key) => {
    setStemStates((prev) => ({
      ...prev,
      [key]: { ...prev[key], solo: !prev[key].solo },
    }));
  };

  const handleVolumeChange = (key, val) => {
    setStemStates((prev) => ({
      ...prev,
      [key]: { ...prev[key], volume: val },
    }));
  };

  const handlePanChange = (key, val) => {
    setStemStates((prev) => ({
      ...prev,
      [key]: { ...prev[key], pan: val },
    }));
  };

  const handleResetAllMix = () => {
    setStemStates(createDefaultStemStates());
    setMidiState((prev) => ({ ...prev, muted: true, solo: false }));
  };

  // MIDI / AI Inspiration Tune actions
  const handleExtractMidiExact = () => {
    const { notes, keyInfo } = extractMidiFromSelection(stemBuffersRef.current, stemStates);
    setMidiNotes(notes);
    setMidiKeyLabel(keyInfo?.label || '');
    setMidiMode('exact');
    setMidiState((prev) => ({ ...prev, muted: false }));
  };

  const handleGenerateMidiInspire = () => {
    const { notes: baseNotes } = extractMidiFromSelection(stemBuffersRef.current, stemStates);
    const { notes: inspNotes, keyInfo } = generateInspirationTune(baseNotes, duration);
    setMidiNotes(inspNotes);
    setMidiKeyLabel(keyInfo?.label || '');
    setMidiMode('inspire');
    setMidiState((prev) => ({ ...prev, muted: false }));
  };

  const handleDownloadMidi = () => {
    if (!midiNotes.length) return;
    const blob = encodeNotesToMidiBlob(midiNotes, 120);
    const safeTitle = (metadata?.title || 'track').replace(/[<>:"/\\|?*]+/g, '_');
    const suffix = midiMode === 'inspire' ? 'inspiration_tune' : 'midi_tune';
    triggerBlobDownload(blob, `${safeTitle}_${suffix}.mid`);
  };

  // Karaoke & Vocal Isolation shortcuts
  const handleToggleKaraoke = () => {
    setStemStates((prev) => ({
      ...prev,
      vocals: { ...prev.vocals, muted: !prev.vocals.muted, solo: false },
    }));
  };

  const handleToggleSoloVocals = () => {
    setStemStates((prev) => ({
      ...prev,
      vocals: { ...prev.vocals, solo: !prev.vocals.solo, muted: false },
    }));
  };

  // Transport controls
  const handleTogglePlay = async () => {
    if (!hasAudio) return;
    if (engineRef.current.isPlaying) {
      engineRef.current.pause();
      setIsPlaying(false);
    } else {
      await engineRef.current.play();
      setIsPlaying(true);
    }
  };

  const handleStopRewind = () => {
    engineRef.current?.stop(true);
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleSeek = (t) => {
    engineRef.current?.seek(t);
    setCurrentTime(t);
  };

  const handleSpeedChange = (rate) => {
    setPlaybackRate(rate);
    engineRef.current?.setPlaybackRate(rate);
  };

  const handleMasterVolumeChange = (vol) => {
    setMasterVolume(vol);
    engineRef.current?.setMasterVolume(vol);
  };

  const handleSetLoopRange = (start, end, enable = true) => {
    setLoopStart(start);
    setLoopEnd(end);
    setLoopEnabled(enable);
    engineRef.current?.setLoop(enable, start, end);
  };

  const handleToggleLoop = () => {
    const next = !loopEnabled;
    const s = loopEnd > loopStart + 0.3 ? loopStart : 0;
    const e = loopEnd > loopStart + 0.3 ? loopEnd : duration;
    handleSetLoopRange(s, e, next);
  };

  const handleClearLoop = () => {
    setLoopEnabled(false);
    engineRef.current?.setLoop(false, 0, duration);
  };

  // Export single stem or full custom mix in MP3 / FLAC / WAV
  const handleDownloadStem = async (key) => {
    const buf = stemBuffersRef.current[key];
    if (!buf) return;
    try {
      const wavBlob = await renderSingleStemToWav(buf, key === 'vocals', studioVoiceEnabled);
      const safeTitle = (metadata?.title || 'track').replace(/[<>:"/\\|?*]+/g, '_');
      await exportAudioInFormat(wavBlob, `${safeTitle}_${key}`, exportFormat);
    } catch (err) {
      setErrorBanner(`Stem export failed: ${err.message}`);
    }
  };

  const handleExportMix = async () => {
    if (!hasAudio || isExportingMix) return;
    setIsExportingMix(true);
    try {
      const wavBlob = await renderMixToWav(
        stemBuffersRef.current,
        stemStates,
        masterVolume,
        studioVoiceEnabled
      );
      const safeTitle = (metadata?.title || 'track').replace(/[<>:"/\\|?*]+/g, '_');
      await exportAudioInFormat(wavBlob, `${safeTitle}_honeyfa_mix`, exportFormat);
    } catch (err) {
      setErrorBanner(`Export failed: ${err.message}`);
    } finally {
      setIsExportingMix(false);
    }
  };

  // Lyrics actions
  const handleSearchLyrics = async (query) => {
    try {
      const res = await fetch('/api/lyrics/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, duration }),
      });
      const data = await res.json();
      setLyricsCandidates(data.candidates || []);
      setSearchNotice(data.notice || '');
      if (data.best && (!lyrics?.lines || lyrics.lines.length === 0)) {
        setLyrics(data.best);
      }
    } catch (err) {
      setErrorBanner(`Lyrics search failed: ${err.message}`);
    }
  };

  const handleRunWhisper = async () => {
    const targetBuffer = stemBuffersRef.current.vocals || rawBufferRef.current;
    if (!targetBuffer || isTranscribing) return;
    setIsTranscribing(true);
    setTranscribeProgress(0.05);
    setTranscribeStatus('Starting Whisper AI...');
    setErrorBanner('');

    try {
      const result = await transcribeVocalsToLyrics(targetBuffer, (p, status) => {
        if (typeof p === 'number') setTranscribeProgress(p);
        if (status) setTranscribeStatus(status);
      });
      setLyrics(result);
    } catch (err) {
      setErrorBanner(`Whisper transcription failed: ${err.message}`);
    } finally {
      setIsTranscribing(false);
    }
  };

  return (
    <div className="studio-shell">
      <SourceInputBar
        onUploadFile={handleUploadFile}
        onSubmitYouTube={handleSubmitYouTube}
        onClearAll={handleClearAll}
        onLoadDemo={handleLoadDemo}
        engine={engine}
        onEngineChange={setEngine}
        stemCount={stemCount}
        onStemCountChange={handleStemCountChange}
        hasAudio={hasAudio}
        isBusy={isSeparating}
      />

      {errorBanner && (
        <div className="error-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={15} />
            <span>{errorBanner}</span>
          </div>
          <button type="button" onClick={() => setErrorBanner('')} style={{ color: '#ffb3ae' }}>
            <X size={15} />
          </button>
        </div>
      )}

      <main className={`workspace-main ${lyricsCollapsed ? 'lyrics-collapsed' : ''}`}>
        <TimelineEditor
          metadata={metadata}
          hasAudio={hasAudio}
          activeStemKeys={activeStemKeys}
          stemPeaks={stemPeaks}
          stemStates={stemStates}
          stemLevels={stemLevels}
          studioVoiceEnabled={studioVoiceEnabled}
          onToggleStudioVoice={() => setStudioVoiceEnabled((v) => !v)}
          midiNotes={midiNotes}
          midiKeyLabel={midiKeyLabel}
          midiMode={midiMode}
          midiTone={midiTone}
          midiState={midiState}
          onToggleMidiMute={() => setMidiState((s) => ({ ...s, muted: !s.muted }))}
          onToggleMidiSolo={() => setMidiState((s) => ({ ...s, solo: !s.solo }))}
          onMidiVolumeChange={(v) => setMidiState((s) => ({ ...s, volume: v }))}
          onMidiToneChange={setMidiTone}
          onExtractMidiExact={handleExtractMidiExact}
          onGenerateMidiInspire={handleGenerateMidiInspire}
          onDownloadMidi={handleDownloadMidi}
          duration={duration}
          currentTime={currentTime}
          loopEnabled={loopEnabled}
          loopStart={loopStart}
          loopEnd={loopEnd}
          isSeparating={isSeparating}
          separationProgress={separationProgress}
          separationPhase={separationPhase}
          engine={engine}
          onToggleMute={handleToggleMute}
          onToggleSolo={handleToggleSolo}
          onVolumeChange={handleVolumeChange}
          onPanChange={handlePanChange}
          onResetAllMix={handleResetAllMix}
          onDownloadStem={handleDownloadStem}
          onSeek={handleSeek}
          onSetLoopRange={handleSetLoopRange}
          onClearLoop={handleClearLoop}
          onReseparate={handleReseparate}
          onUploadFile={handleUploadFile}
          onLoadDemo={handleLoadDemo}
        />

        {!lyricsCollapsed ? (
          <LyricsPanel
            metadata={metadata}
            lyrics={lyrics}
            lyricsCandidates={lyricsCandidates}
            searchNotice={searchNotice}
            currentTime={currentTime}
            hasAudio={hasAudio}
            vocalsMuted={stemStates.vocals?.muted}
            vocalsSolo={stemStates.vocals?.solo}
            isTranscribing={isTranscribing}
            transcribeProgress={transcribeProgress}
            transcribeStatus={transcribeStatus}
            onToggleKaraoke={handleToggleKaraoke}
            onToggleSoloVocals={handleToggleSoloVocals}
            onSeek={handleSeek}
            onSearchLyrics={handleSearchLyrics}
            onSelectLyrics={(cand) => setLyrics(cand)}
            onRunWhisper={handleRunWhisper}
            onUpdateLyricsLines={(lines, isSynced, source) =>
              setLyrics({ source, isSynced, lines, rawLrc: '' })
            }
            onCollapse={() => setLyricsCollapsed(true)}
          />
        ) : (
          <aside
            className="lyrics-dock-collapsed"
            onClick={() => setLyricsCollapsed(false)}
            title="Expand Synced Lyrics Panel"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setLyricsCollapsed(false);
            }}
          >
            <button type="button" className="adobe-toggle-btn" aria-label="Expand Synced Lyrics Panel">
              <ChevronsLeft size={14} />
            </button>
            <AlignLeft size={16} color="var(--stem-vocals)" />
            <span className="dock-vertical-label">Synced Lyrics</span>
          </aside>
        )}
      </main>

      <TransportBar
        hasAudio={hasAudio}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        playbackRate={playbackRate}
        masterVolume={masterVolume}
        loopEnabled={loopEnabled}
        exportFormat={exportFormat}
        onExportFormatChange={setExportFormat}
        isExportingMix={isExportingMix}
        onTogglePlay={handleTogglePlay}
        onStopRewind={handleStopRewind}
        onSeek={handleSeek}
        onSpeedChange={handleSpeedChange}
        onMasterVolumeChange={handleMasterVolumeChange}
        onToggleLoop={handleToggleLoop}
        onExportMix={handleExportMix}
      />
    </div>
  );
}
