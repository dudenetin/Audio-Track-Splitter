import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import SourceInputBar from './components/SourceInputBar.jsx';
import TimelineEditor from './components/TimelineEditor.jsx';
import LyricsPanel from './components/LyricsPanel.jsx';
import TransportBar from './components/TransportBar.jsx';
import { StemPlayerEngine } from './audio/stemPlayerEngine.js';
import { runStemSeparation } from './audio/stemSeparator.js';
import { transcribeVocalsToLyrics } from './audio/whisperLyrics.js';
import { DEMO_SYNCED_LYRICS, generateDemoAudioBuffer } from './utils/demoGenerator.js';
import {
  encodeAudioBufferToWav,
  renderMixToWav,
  triggerBlobDownload,
} from './utils/wavEncoder.js';

const DEFAULT_STEM_STATES = {
  vocals: { volume: 1, muted: false, solo: false, pan: 0 },
  drums: { volume: 1, muted: false, solo: false, pan: 0 },
  bass: { volume: 1, muted: false, solo: false, pan: 0 },
  other: { volume: 1, muted: false, solo: false, pan: 0 },
};

function cloneStemStates() {
  return {
    vocals: { ...DEFAULT_STEM_STATES.vocals },
    drums: { ...DEFAULT_STEM_STATES.drums },
    bass: { ...DEFAULT_STEM_STATES.bass },
    other: { ...DEFAULT_STEM_STATES.other },
  };
}

export default function App() {
  const engineRef = useRef(null);
  const rawBufferRef = useRef(null);
  const stemBuffersRef = useRef({});

  const [engine, setEngine] = useState('dsp'); // 'dsp' | 'demucs'
  const [metadata, setMetadata] = useState(null);
  const [hasAudio, setHasAudio] = useState(false);

  const [stemStates, setStemStates] = useState(cloneStemStates);
  const [stemPeaks, setStemPeaks] = useState({});
  const [stemLevels, setStemLevels] = useState({ vocals: 0, drums: 0, bass: 0, other: 0 });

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

  const [isExportingMix, setIsExportingMix] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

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

  // Push stem mixer state changes immediately to Web Audio graph
  useEffect(() => {
    engineRef.current?.setStemStates(stemStates);
  }, [stemStates]);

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
    async (audioBuffer, selectedEngine = engine) => {
      const player = engineRef.current;
      const ctx = player.ensureContext();
      player.stop(true);
      setIsPlaying(false);
      rawBufferRef.current = audioBuffer;

      setIsSeparating(true);
      setSeparationProgress(0.04);
      setSeparationPhase(
        selectedEngine === 'demucs'
          ? 'Preparing AI HTDemucs model...'
          : 'Splitting stems via Spectral DSP...'
      );
      setErrorBanner('');

      try {
        const { stemBuffers, peaks } = await runStemSeparation({
          audioBuffer,
          audioCtx: ctx,
          engine: selectedEngine,
          onProgress: (p, phase) => {
            if (typeof p === 'number') setSeparationProgress(p);
            if (phase) setSeparationPhase(phase);
          },
        });

        stemBuffersRef.current = stemBuffers;
        setStemPeaks(peaks);
        setStemStates(cloneStemStates());
        player.loadStems(stemBuffers);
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
            ? `AI HTDemucs failed (${err.message}). Switched to Fast Spectral DSP or retry.`
            : `Stem separation failed: ${err.message}`
        );
        if (selectedEngine === 'demucs') {
          setEngine('dsp');
          const { stemBuffers, peaks } = await runStemSeparation({
            audioBuffer,
            audioCtx: ctx,
            engine: 'dsp',
            onProgress: (p, phase) => {
              if (typeof p === 'number') setSeparationProgress(p);
              if (phase) setSeparationPhase(phase);
            },
          });
          stemBuffersRef.current = stemBuffers;
          setStemPeaks(peaks);
          setStemStates(cloneStemStates());
          player.loadStems(stemBuffers);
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
    [engine]
  );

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

      // Upload in parallel to extract ID3 tags, album art & LRCLIB synced lyrics
      const formData = new FormData();
      formData.append('audio', file);
      const metaPromise = fetch('/api/upload', { method: 'POST', body: formData })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      const [, serverPayload] = await Promise.all([
        processDecodedAudio(decoded, engine),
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
    setSeparationPhase('Fetching YouTube audio & timed captions...');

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
      await processDecodedAudio(decoded, engine);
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
      artist: 'StemLab Synthesizer',
      album: '4-Stem Showcase',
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
    await processDecodedAudio(demoBuf, engine);
  };

  const handleReseparate = async () => {
    if (!rawBufferRef.current || isSeparating) return;
    await processDecodedAudio(rawBufferRef.current, engine);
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
    setStemStates(cloneStemStates());
  };

  // Karaoke & Vocal Isolation shortcuts from Lyrics Panel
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

  // Export single stem or full custom mix
  const handleDownloadStem = (key) => {
    const buf = stemBuffersRef.current[key];
    if (!buf) return;
    const blob = encodeAudioBufferToWav(buf);
    const safeTitle = (metadata?.title || 'track').replace(/[<>:"/\\|?*]+/g, '_');
    triggerBlobDownload(blob, `${safeTitle}_${key}.wav`);
  };

  const handleExportMix = async () => {
    if (!hasAudio || isExportingMix) return;
    setIsExportingMix(true);
    try {
      const blob = await renderMixToWav(stemBuffersRef.current, stemStates, masterVolume);
      const safeTitle = (metadata?.title || 'track').replace(/[<>:"/\\|?*]+/g, '_');
      triggerBlobDownload(blob, `${safeTitle}_custom_mix.wav`);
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
        onLoadDemo={handleLoadDemo}
        engine={engine}
        onEngineChange={setEngine}
        isBusy={isSeparating}
      />

      {errorBanner && (
        <div className="error-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={15} />
            <span>{errorBanner}</span>
          </div>
          <button type="button" onClick={() => setErrorBanner('')} style={{ color: '#fca5a5' }}>
            <X size={15} />
          </button>
        </div>
      )}

      <main className="workspace-main">
        <TimelineEditor
          metadata={metadata}
          hasAudio={hasAudio}
          stemPeaks={stemPeaks}
          stemStates={stemStates}
          stemLevels={stemLevels}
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
        />
      </main>

      <TransportBar
        hasAudio={hasAudio}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        playbackRate={playbackRate}
        masterVolume={masterVolume}
        loopEnabled={loopEnabled}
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
