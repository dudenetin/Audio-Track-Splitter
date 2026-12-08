import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { parseFile } from 'music-metadata';
import ffmpegPath from 'ffmpeg-static';
import youtubedl from 'youtube-dl-exec';
import { Innertube } from 'youtubei.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT_DIR, '.cache');
const UPLOADS_DIR = path.join(CACHE_DIR, 'uploads');
const YOUTUBE_DIR = path.join(CACHE_DIR, 'youtube');
const TMP_DIR = path.join(CACHE_DIR, 'tmp');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(YOUTUBE_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const PORT = Number(process.env.PORT || 5175);
const IS_PROD = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';

// Helper: Extract 11-character YouTube video ID from any URL format
function extractYouTubeId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      for (const prefix of ['shorts', 'embed', 'live', 'v']) {
        const idx = parts.indexOf(prefix);
        if (idx !== -1 && parts[idx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[idx + 1])) {
          return parts[idx + 1];
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

// Helper: Clean up messy video/file titles for lyric searches
function parseArtistAndTitle(rawTitle = '', fallbackAuthor = '') {
  let clean = rawTitle
    .replace(/\.[^/.]+$/, '') // remove extension
    .replace(/[\(\[][^)\]]*(official|video|audio|lyrics|lyric|mv|hd|4k|remaster|visualizer|live|explicit|clean|hq|kbps)[^)\]]*[\)\]]/gi, '')
    .replace(/\b(ft\.?|feat\.?|featuring)\b.*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  let artist = (fallbackAuthor || '').replace(/\s*-\s*Topic$/i, '').trim();
  let title = clean;

  const dashMatch = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    artist = dashMatch[1].trim();
    title = dashMatch[2].trim();
  }

  return { artist, title: title || rawTitle };
}

// Helper: Parse synced LRC string into structured lines
function parseLrcText(lrcText = '') {
  const lines = [];
  const tagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const rawLine of lrcText.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(tagRegex)];
    if (!matches.length) continue;
    const text = rawLine.replace(tagRegex, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const fracRaw = m[3] || '0';
      const frac = fracRaw.length === 3 ? Number(fracRaw) / 1000 : Number(fracRaw) / 100;
      const time = min * 60 + sec + frac;
      lines.push({ time: Number(time.toFixed(3)), text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines.map((item, idx) => ({
    id: `line-${idx}-${Math.round(item.time * 1000)}`,
    time: item.time,
    endTime: idx < lines.length - 1 ? lines[idx + 1].time : item.time + 5,
    text: item.text,
  }));
}

// Helper: Parse VTT / SRT caption timestamps to seconds
function parseSubTimestamp(str = '') {
  const clean = str.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function parseVttOrSrtCaptions(raw = '') {
  const lines = [];
  const blocks = raw.replace(/\r/g, '').split(/\n\n+/);
  for (const block of blocks) {
    const rows = block.split('\n').map((r) => r.trim()).filter(Boolean);
    const arrowIdx = rows.findIndex((r) => r.includes('-->'));
    if (arrowIdx === -1) continue;
    const [startStr, endStrRaw] = rows[arrowIdx].split('-->');
    const endStr = (endStrRaw || '').trim().split(/\s+/)[0];
    const start = parseSubTimestamp(startStr);
    const end = parseSubTimestamp(endStr);
    if (start == null) continue;
    const text = rows
      .slice(arrowIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    // Skip duplicate rolling auto-caption repetitions
    if (lines.length > 0 && lines[lines.length - 1].text === text) continue;
    lines.push({
      id: `yt-sub-${lines.length}`,
      time: Number(start.toFixed(3)),
      endTime: Number((end != null && end > start ? end : start + 3.5).toFixed(3)),
      text,
    });
  }
  return lines;
}

// Helper: Query LRCLIB first, then fall back to iTunes + Lyrics.ovh if LRCLIB is blocked or misses
async function queryLrcLib({ trackName, artistName, albumName, duration, query }) {
  const headers = {
    'User-Agent': 'HoneyFaStudio/2.0.0 (local-audio-splitter)',
  };

  const formatRecord = (rec) => {
    if (!rec) return null;
    const hasSynced = Boolean(rec.syncedLyrics && rec.syncedLyrics.trim());
    const lines = hasSynced
      ? parseLrcText(rec.syncedLyrics)
      : (rec.plainLyrics || '')
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((text, idx) => ({
            id: `plain-${idx}`,
            time: null,
            endTime: null,
            text,
          }));

    return {
      id: rec.id,
      trackName: rec.trackName,
      artistName: rec.artistName,
      albumName: rec.albumName,
      duration: rec.duration,
      isSynced: hasSynced,
      source: hasSynced ? 'lrclib-synced' : 'lrclib-plain',
      rawLrc: rec.syncedLyrics || '',
      plainLyrics: rec.plainLyrics || '',
      lines,
    };
  };

  let lrclibBlocked = false;

  try {
    if (trackName && artistName) {
      const params = new URLSearchParams({
        track_name: trackName,
        artist_name: artistName,
      });
      if (albumName) params.set('album_name', albumName);
      if (duration && Number.isFinite(duration)) params.set('duration', String(Math.round(duration)));

      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
        headers,
        signal: AbortSignal.timeout(3500),
      });
      if (res.status === 403 || res.status === 503) {
        lrclibBlocked = true;
      } else if (res.ok) {
        const data = await res.json();
        const formatted = formatRecord(data);
        if (formatted && formatted.lines.length > 0) {
          return { best: formatted, candidates: [formatted], notice: '' };
        }
      }
    }

    if (!lrclibBlocked) {
      const searchParams = new URLSearchParams();
      if (query) {
        searchParams.set('q', query);
      } else if (trackName) {
        searchParams.set('q', [artistName, trackName].filter(Boolean).join(' '));
      }
      if (searchParams.toString()) {
        const searchRes = await fetch(`https://lrclib.net/api/search?${searchParams.toString()}`, {
          headers,
          signal: AbortSignal.timeout(3500),
        });
        if (searchRes.status === 403 || searchRes.status === 503) {
          lrclibBlocked = true;
        } else if (searchRes.ok) {
          const list = await searchRes.json();
          if (Array.isArray(list) && list.length > 0) {
            const candidates = list.slice(0, 12).map(formatRecord).filter((c) => c && c.lines.length > 0);
            const sorted = [...candidates].sort((a, b) => {
              if (a.isSynced !== b.isSynced) return a.isSynced ? -1 : 1;
              if (duration && a.duration && b.duration) {
                return Math.abs(a.duration - duration) - Math.abs(b.duration - duration);
              }
              return 0;
            });
            if (sorted.length > 0) {
              return { best: sorted[0], candidates: sorted, notice: '' };
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('LRCLIB query failed:', err.message);
  }

  // Fallback: iTunes track resolution + Lyrics.ovh
  try {
    const searchTerm = query || [artistName, trackName].filter(Boolean).join(' ').trim();
    if (!searchTerm) return { best: null, candidates: [], notice: '' };

    let pairs = [];
    if (artistName && trackName) {
      pairs.push({ artist: artistName, track: trackName, dur: duration || 0, album: albumName || '' });
    }

    const itunesRes = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}&entity=song&limit=4`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (itunesRes.ok) {
      const itunesJson = await itunesRes.json();
      for (const item of itunesJson?.results || []) {
        if (item.artistName && item.trackName) {
          pairs.push({
            artist: item.artistName,
            track: item.trackName,
            dur: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 0,
            album: item.collectionName || '',
          });
        }
      }
    }

    // Deduplicate artist/track pairs
    const seen = new Set();
    const candidates = [];
    for (const pair of pairs.slice(0, 4)) {
      const key = `${pair.artist.toLowerCase()}::${pair.track.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      try {
        const lyrRes = await fetch(
          `https://api.lyrics.ovh/v1/${encodeURIComponent(pair.artist)}/${encodeURIComponent(pair.track)}`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (!lyrRes.ok) continue;
        const lyrJson = await lyrRes.json();
        const plain = (lyrJson?.lyrics || '').trim();
        if (!plain) continue;

        const lines = plain
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((text, idx) => ({
            id: `ovh-${candidates.length}-${idx}`,
            time: null,
            endTime: null,
            text,
          }));

        if (lines.length > 0) {
          candidates.push({
            id: `ovh-${candidates.length}-${pair.track}`,
            trackName: pair.track,
            artistName: pair.artist,
            albumName: pair.album,
            duration: pair.dur,
            isSynced: false,
            source: 'lrclib-plain',
            rawLrc: '',
            plainLyrics: plain,
            lines,
          });
        }
      } catch {
        // try next candidate
      }
    }

    if (candidates.length > 0) {
      return {
        best: candidates[0],
        candidates,
        notice: lrclibBlocked
          ? 'Synced LRCLIB is blocked on this network — fetched plain lyrics via Lyrics.ovh (use Tap-Sync or AI Transcribe to add timestamps).'
          : '',
      };
    }

    return {
      best: null,
      candidates: [],
      notice: lrclibBlocked
        ? `LRCLIB is blocked by network policy and no Lyrics.ovh match was found for "${searchTerm}".`
        : `No lyrics found for "${searchTerm}". Try "AI Transcribe" or paste custom lyrics.`,
    };
  } catch (err) {
    console.warn('Fallback lyrics lookup failed:', err.message);
    return {
      best: null,
      candidates: [],
      notice: 'Lyrics lookup failed on this network. Use AI Transcribe or Edit/Paste lyrics.',
    };
  }
}

// Helper: Extract embedded lyrics from music-metadata object
function extractEmbeddedLyrics(metadata) {
  const lyricsEntries = metadata?.common?.lyrics;
  if (Array.isArray(lyricsEntries) && lyricsEntries.length > 0) {
    for (const entry of lyricsEntries) {
      if (entry?.syncText && Array.isArray(entry.syncText) && entry.syncText.length > 0) {
        const lines = entry.syncText
          .map((s, idx) => ({
            id: `id3-${idx}`,
            time: (s.timestamp || 0) / 1000,
            endTime:
              idx < entry.syncText.length - 1
                ? (entry.syncText[idx + 1].timestamp || 0) / 1000
                : (s.timestamp || 0) / 1000 + 4,
            text: (s.text || '').trim(),
          }))
          .filter((l) => l.text);
        if (lines.length > 0) {
          return { source: 'embedded-id3-synced', isSynced: true, lines, rawLrc: '' };
        }
      }
      const textVal = typeof entry === 'string' ? entry : entry?.text;
      if (textVal && typeof textVal === 'string') {
        const parsedLrc = parseLrcText(textVal);
        if (parsedLrc.length > 0) {
          return { source: 'embedded-id3-synced', isSynced: true, lines: parsedLrc, rawLrc: textVal };
        }
        const plainLines = textVal
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((text, idx) => ({ id: `id3-plain-${idx}`, time: null, endTime: null, text }));
        if (plainLines.length > 0) {
          return { source: 'embedded-id3-plain', isSynced: false, lines: plainLines, rawLrc: '' };
        }
      }
    }
  }
  return null;
}

// Lazy singleton for Innertube
let ytClientPromise = null;
async function getYouTubeClient() {
  if (!ytClientPromise) {
    ytClientPromise = Innertube.create({
      lang: 'en',
      location: 'US',
      retrieve_player: true,
    }).catch((err) => {
      ytClientPromise = null;
      throw err;
    });
  }
  return ytClientPromise;
}

// Helper: Extract YouTube timedtext captions via youtubei.js transcript or caption_tracks
async function extractYouTubeLyrics(videoInfo) {
  try {
    const transcriptData = await videoInfo.getTranscript();
    const segments = transcriptData?.transcript?.content?.body?.initial_segments;
    if (Array.isArray(segments) && segments.length > 0) {
      const mapped = segments
        .filter((seg) => seg?.snippet?.text)
        .map((seg, idx) => {
          const start = Number(seg.start_ms || 0) / 1000;
          const end = seg.end_ms ? Number(seg.end_ms) / 1000 : start + 4;
          return {
            id: `yt-cap-${idx}`,
            time: Number(start.toFixed(3)),
            endTime: Number(end.toFixed(3)),
            text: seg.snippet.text.replace(/\s+/g, ' ').trim(),
          };
        })
        .filter((l) => l.text);

      if (mapped.length > 0) {
        return {
          source: 'youtube-captions',
          isSynced: true,
          lines: mapped,
          rawLrc: '',
        };
      }
    }
  } catch {
    // fallback to caption_tracks
  }

  try {
    const tracks = videoInfo?.captions?.caption_tracks;
    if (Array.isArray(tracks) && tracks.length > 0) {
      const preferred =
        tracks.find((t) => t.language_code?.startsWith('en') && t.kind !== 'asr') ||
        tracks.find((t) => t.language_code?.startsWith('en')) ||
        tracks[0];
      if (preferred?.base_url) {
        const res = await fetch(`${preferred.base_url}&fmt=json3`);
        if (res.ok) {
          const json = await res.json();
          const events = Array.isArray(json?.events) ? json.events : [];
          const lines = [];
          for (const ev of events) {
            if (!ev.segs || typeof ev.tStartMs !== 'number') continue;
            const text = ev.segs
              .map((s) => s.utf8 || '')
              .join('')
              .replace(/\s+/g, ' ')
              .trim();
            if (!text || text === '\n') continue;
            const start = ev.tStartMs / 1000;
            const dur = (ev.dDurationMs || 3500) / 1000;
            lines.push({
              id: `yt-tt-${lines.length}`,
              time: Number(start.toFixed(3)),
              endTime: Number((start + dur).toFixed(3)),
              text,
            });
          }
          if (lines.length > 0) {
            return {
              source: 'youtube-captions',
              isSynced: true,
              lines,
              rawLrc: '',
            };
          }
        }
      }
    }
  } catch (err) {
    console.warn('YouTube timedtext fallback failed:', err.message);
  }

  return null;
}

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
};
const AUDIO_EXTS = Object.keys(MIME_BY_EXT);
const isAudioFilename = (name) => AUDIO_EXTS.includes(path.extname(name).toLowerCase());

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp3';
    const safeId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext.toLowerCase()}`;
    cb(null, safeId);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 200 * 1024 * 1024 },
});

const memUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 250 * 1024 * 1024 },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Enable cross-origin isolation for SharedArrayBuffer (ONNX / Whisper WASM)
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    next();
  });

  // Serve ONNX Runtime Web WASM assets locally so AI Engine needs no external CDN
  const ortDistDir = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
  if (fs.existsSync(ortDistDir)) {
    app.use('/ort-wasm', express.static(ortDistDir));
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      ffmpegAvailable: Boolean(ffmpegPath && fs.existsSync(ffmpegPath)),
      nodeVersion: process.version,
    });
  });

  // Stream cached/uploaded audio with Range support
  app.get('/api/audio/:scope/:filename', (req, res) => {
    const { scope, filename } = req.params;
    const baseDir = scope === 'youtube' ? YOUTUBE_DIR : scope === 'uploads' ? UPLOADS_DIR : null;
    if (!baseDir) return res.status(400).json({ error: 'Invalid audio scope' });

    const safeName = path.basename(filename);
    const filePath = path.join(baseDir, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Audio file not found' });
    }

    const stat = fs.statSync(filePath);
    const ext = path.extname(safeName).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    const range = req.headers.range;

    if (range) {
      const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(startStr, 10);
      const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': stat.size,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(filePath).pipe(res);
    }
  });

  // Handle MP3 / Audio file upload + metadata + embedded/LRCLIB synced lyrics
  app.post('/api/upload', upload.single('audio'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No audio file uploaded.' });
      }

      const filePath = req.file.path;
      const originalName = req.file.originalname || req.file.filename;
      let parsedMeta = null;

      try {
        parsedMeta = await parseFile(filePath, { duration: true });
      } catch (err) {
        console.warn('Metadata parse warning:', err.message);
      }

      const common = parsedMeta?.common || {};
      const format = parsedMeta?.format || {};
      const fallbackInfo = parseArtistAndTitle(originalName, '');

      const title = common.title?.trim() || fallbackInfo.title;
      const artist = common.artist?.trim() || fallbackInfo.artist;
      const album = common.album?.trim() || '';
      const duration = format.duration || 0;

      let coverUrl = null;
      if (Array.isArray(common.picture) && common.picture.length > 0) {
        const pic = common.picture[0];
        const b64 = Buffer.from(pic.data).toString('base64');
        coverUrl = `data:${pic.format};base64,${b64}`;
      }

      // Check embedded lyrics first, then LRCLIB
      let lyrics = extractEmbeddedLyrics(parsedMeta);
      let lyricsCandidates = [];

      if (!lyrics || !lyrics.isSynced) {
        const lrcResult = await queryLrcLib({
          trackName: title,
          artistName: artist,
          albumName: album,
          duration,
          query: !artist ? title : undefined,
        });
        lyricsCandidates = lrcResult.candidates || [];
        if (lrcResult.best) {
          lyrics = lrcResult.best;
        }
      }

      res.json({
        trackId: req.file.filename,
        sourceType: 'upload',
        audioUrl: `/api/audio/uploads/${encodeURIComponent(req.file.filename)}`,
        metadata: {
          title,
          artist: artist || 'Uploaded Audio',
          album,
          duration,
          coverUrl,
          originalName,
          sampleRate: format.sampleRate || 44100,
          bitrate: format.bitrate || null,
        },
        lyrics: lyrics || { source: 'none', isSynced: false, lines: [], rawLrc: '' },
        lyricsCandidates,
      });
    } catch (err) {
      console.error('Upload error:', err);
      res.status(500).json({ error: err.message || 'Failed to process uploaded file.' });
    }
  });

  // Handle YouTube URL -> download audio + fetch captions / LRCLIB lyrics
  app.post('/api/youtube', async (req, res) => {
    try {
      const { url } = req.body || {};
      const videoId = extractYouTubeId(url);
      if (!videoId) {
        return res.status(400).json({ error: 'Invalid YouTube link. Please paste a valid youtube.com or youtu.be URL.' });
      }

      const metaCachePath = path.join(YOUTUBE_DIR, `${videoId}.meta.json`);

      // Check cache first
      const cachedAudioFile = fs
        .readdirSync(YOUTUBE_DIR)
        .find((f) => f.startsWith(`${videoId}.`) && isAudioFilename(f));

      if (cachedAudioFile && fs.existsSync(metaCachePath)) {
        try {
          const cached = JSON.parse(fs.readFileSync(metaCachePath, 'utf8'));
          return res.json({
            ...cached,
            cached: true,
            audioUrl: `/api/audio/youtube/${encodeURIComponent(cachedAudioFile)}`,
          });
        } catch {
          // continue and re-fetch if corrupted
        }
      }

      let ytInfo = null;
      let ytLyrics = null;
      let videoTitle = `YouTube Track (${videoId})`;
      let channelName = 'YouTube';
      let duration = 0;
      let coverUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      // Step 1: Fetch metadata & YouTube captions via youtubei.js
      try {
        const yt = await getYouTubeClient();
        ytInfo = await yt.getInfo(videoId);
        const basic = ytInfo?.basic_info;
        if (basic) {
          videoTitle = basic.title || videoTitle;
          channelName = basic.author || basic.channel?.name || channelName;
          duration = Number(basic.duration || 0);
          if (Array.isArray(basic.thumbnail) && basic.thumbnail.length > 0) {
            coverUrl = basic.thumbnail[basic.thumbnail.length - 1].url || coverUrl;
          }
        }
        ytLyrics = await extractYouTubeLyrics(ytInfo);
      } catch (err) {
        console.warn('youtubei.js metadata/transcript warning:', err.message);
      }

      // Step 2: Download audio via yt-dlp (youtube-dl-exec + ffmpeg-static) or fallback to youtubei.js
      let downloadedFilename = null;
      const targetUrl = `https://www.youtube.com/watch?v=${videoId}`;

      try {
        const outTemplate = path.join(YOUTUBE_DIR, `${videoId}.%(ext)s`);
        const ytdlOpts = {
          extractAudio: true,
          audioFormat: 'mp3',
          audioQuality: 2,
          output: outTemplate,
          noPlaylist: true,
          noWarnings: true,
          noCheckCertificates: true,
        };
        if (ffmpegPath && fs.existsSync(ffmpegPath)) {
          ytdlOpts.ffmpegLocation = ffmpegPath;
        }
        await youtubedl(targetUrl, ytdlOpts);
        downloadedFilename = fs
          .readdirSync(YOUTUBE_DIR)
          .find((f) => f.startsWith(`${videoId}.`) && isAudioFilename(f));
      } catch (ytdlpErr) {
        console.warn('yt-dlp audio download failed, trying youtubei.js stream fallback:', ytdlpErr.message);
      }

      // Step 2b: Best-effort YouTube captions via yt-dlp (isolated so 429 caption errors never break audio)
      if (!ytLyrics) {
        try {
          const outTemplate = path.join(YOUTUBE_DIR, `${videoId}.%(ext)s`);
          await youtubedl(targetUrl, {
            skipDownload: true,
            writeSubs: true,
            writeAutoSubs: true,
            subLangs: 'en,en-orig,ta',
            subFormat: 'vtt/srt',
            ignoreErrors: true,
            output: outTemplate,
            noPlaylist: true,
            noWarnings: true,
            noCheckCertificates: true,
          });
        } catch {
          // ignore subtitle download rate limits
        }
        const subFile = fs
          .readdirSync(YOUTUBE_DIR)
          .find((f) => f.startsWith(`${videoId}.`) && (f.endsWith('.vtt') || f.endsWith('.srt')));
        if (subFile) {
          const subRaw = fs.readFileSync(path.join(YOUTUBE_DIR, subFile), 'utf8');
          const parsedSubs = parseVttOrSrtCaptions(subRaw);
          if (parsedSubs.length > 0) {
            ytLyrics = {
              source: 'youtube-captions',
              isSynced: true,
              lines: parsedSubs,
              rawLrc: '',
            };
          }
        }
      }

      // Fallback download via youtubei.js if yt-dlp failed
      if (!downloadedFilename && ytInfo) {
        try {
          const stream = await ytInfo.download({
            type: 'audio',
            quality: 'best',
            format: 'mp4',
          });
          const fallbackPath = path.join(YOUTUBE_DIR, `${videoId}.m4a`);
          await pipeline(stream, fs.createWriteStream(fallbackPath));
          if (fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).size > 1024) {
            downloadedFilename = `${videoId}.m4a`;
          }
        } catch (fallbackErr) {
          console.warn('youtubei.js audio fallback failed:', fallbackErr.message);
        }
      }

      if (!downloadedFilename) {
        return res.status(502).json({
          error:
            'Could not extract audio stream from this YouTube URL (network/proxy restriction or protected video). Try another link or upload an MP3/audio file directly.',
        });
      }

      const fullAudioPath = path.join(YOUTUBE_DIR, downloadedFilename);
      try {
        const parsed = await parseFile(fullAudioPath, { duration: true });
        if (!duration && parsed?.format?.duration) duration = parsed.format.duration;
      } catch {
        // ignore
      }

      const parsedName = parseArtistAndTitle(videoTitle, channelName);
      let finalLyrics = ytLyrics;
      let lyricsCandidates = [];

      // Query LRCLIB too — synced LRC song lyrics are often cleaner than auto-captions!
      const lrcResult = await queryLrcLib({
        trackName: parsedName.title,
        artistName: parsedName.artist,
        duration,
        query: `${parsedName.artist} ${parsedName.title}`.trim(),
      });
      lyricsCandidates = lrcResult.candidates || [];

      if (!finalLyrics && lrcResult.best) {
        finalLyrics = lrcResult.best;
      } else if (finalLyrics && lrcResult.best?.isSynced) {
        // Put LRCLIB match in candidates so user can switch between YouTube Captions and LRCLIB
        lyricsCandidates = [
          {
            id: 'yt-captions',
            trackName: `${parsedName.title} (YouTube Captions)`,
            artistName: channelName,
            isSynced: true,
            source: 'youtube-captions',
            lines: finalLyrics.lines,
            rawLrc: '',
          },
          ...lyricsCandidates,
        ];
      }

      const payload = {
        trackId: videoId,
        sourceType: 'youtube',
        youtubeUrl: targetUrl,
        audioUrl: `/api/audio/youtube/${encodeURIComponent(downloadedFilename)}`,
        metadata: {
          title: parsedName.title,
          rawTitle: videoTitle,
          artist: parsedName.artist || channelName,
          album: 'YouTube Audio',
          duration,
          coverUrl,
        },
        lyrics: finalLyrics || { source: 'none', isSynced: false, lines: [], rawLrc: '' },
        lyricsCandidates,
      };

      fs.writeFileSync(metaCachePath, JSON.stringify(payload, null, 2), 'utf8');
      res.json(payload);
    } catch (err) {
      console.error('YouTube extraction error:', err);
      res.status(500).json({ error: err.message || 'Failed to process YouTube link.' });
    }
  });

  // Search LRCLIB synced lyrics manually
  app.post('/api/lyrics/search', async (req, res) => {
    try {
      const { query, trackName, artistName, duration } = req.body || {};
      const result = await queryLrcLib({ query, trackName, artistName, duration });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Lyrics search failed.' });
    }
  });

  // Transcode exported WAV blob into compact MP3 or lossless FLAC via ffmpeg
  app.post('/api/transcode', memUpload.single('audio'), async (req, res) => {
    const format = String(req.query.format || req.body?.format || 'mp3').toLowerCase();
    if (!['mp3', 'flac'].includes(format)) {
      return res.status(400).json({ error: 'Unsupported format. Use mp3 or flac.' });
    }
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'No WAV audio payload provided.' });
    }

    const ffmpegBin = ffmpegPath && fs.existsSync(ffmpegPath) ? ffmpegPath : 'ffmpeg';
    const jobId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const inPath = path.join(TMP_DIR, `${jobId}.wav`);
    const outPath = path.join(TMP_DIR, `${jobId}.${format}`);

    try {
      fs.writeFileSync(inPath, req.file.buffer);
      const args =
        format === 'mp3'
          ? ['-y', '-i', inPath, '-vn', '-codec:a', 'libmp3lame', '-b:a', '192k', outPath]
          : ['-y', '-i', inPath, '-vn', '-codec:a', 'flac', '-compression_level', '5', outPath];

      await new Promise((resolve, reject) => {
        const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        proc.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        proc.on('error', (err) => reject(err));
        proc.on('close', (code) => {
          if (code === 0 && fs.existsSync(outPath)) resolve();
          else reject(new Error(stderr.slice(-300) || `ffmpeg exited with code ${code}`));
        });
      });

      const outBuf = fs.readFileSync(outPath);
      res.setHeader('Content-Type', format === 'mp3' ? 'audio/mpeg' : 'audio/flac');
      res.setHeader('Content-Length', outBuf.length);
      res.send(outBuf);
    } catch (err) {
      console.error('Transcode error:', err);
      res.status(500).json({ error: `Audio transcode failed: ${err.message}` });
    } finally {
      try { if (fs.existsSync(inPath)) fs.unlinkSync(inPath); } catch {}
      try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
    }
  });

  if (IS_PROD) {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: ROOT_DIR,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, () => {
    console.log(`HoneyFa Studio running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server error:', err);
  process.exit(1);
});
