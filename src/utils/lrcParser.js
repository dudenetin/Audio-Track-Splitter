// Parses LRC, SRT, or plain lyrics text into normalized timed lyric lines

export function parseLrc(lrcText = '') {
  const lines = [];
  const meta = { title: '', artist: '', album: '', offsetMs: 0 };
  const timeTagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const metaRegex = /^\[(ti|ar|al|offset):([^\]]*)\]$/i;

  for (const raw of lrcText.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const metaMatch = trimmed.match(metaRegex);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      const val = metaMatch[2].trim();
      if (key === 'ti') meta.title = val;
      if (key === 'ar') meta.artist = val;
      if (key === 'al') meta.album = val;
      if (key === 'offset') meta.offsetMs = Number(val) || 0;
      continue;
    }

    const matches = [...trimmed.matchAll(timeTagRegex)];
    if (matches.length > 0) {
      const text = trimmed.replace(timeTagRegex, '').trim();
      if (!text) continue;
      for (const m of matches) {
        const min = Number(m[1]);
        const sec = Number(m[2]);
        const fracRaw = m[3] || '0';
        const frac = fracRaw.length === 3 ? Number(fracRaw) / 1000 : Number(fracRaw) / 100;
        const time = Math.max(0, min * 60 + sec + frac + meta.offsetMs / 1000);
        lines.push({ time: Number(time.toFixed(3)), text });
      }
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return lines.map((item, idx) => ({
    id: `lrc-${idx}-${Math.round(item.time * 1000)}`,
    time: item.time,
    endTime: idx < lines.length - 1 ? lines[idx + 1].time : item.time + 5,
    text: item.text,
  }));
}

export function parseSrt(srtText = '') {
  const blocks = srtText.trim().split(/\r?\n\r?\n+/);
  const lines = [];
  const timeRegex = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/;

  for (const block of blocks) {
    const rows = block.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
    const timeIdx = rows.findIndex((r) => timeRegex.test(r));
    if (timeIdx === -1) continue;
    const m = rows[timeIdx].match(timeRegex);
    const start = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    const end = Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    const text = rows
      .slice(timeIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text) {
      lines.push({
        id: `srt-${lines.length}`,
        time: Number(start.toFixed(3)),
        endTime: Number(end.toFixed(3)),
        text,
      });
    }
  }
  return lines;
}

export function parseAnyLyricsInput(rawText = '') {
  const trimmed = rawText.trim();
  if (!trimmed) return { isSynced: false, lines: [] };

  const lrcLines = parseLrc(trimmed);
  if (lrcLines.length > 0) {
    return { isSynced: true, lines: lrcLines };
  }

  const srtLines = parseSrt(trimmed);
  if (srtLines.length > 0) {
    return { isSynced: true, lines: srtLines };
  }

  const plainLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text, idx) => ({
      id: `plain-${idx}`,
      time: null,
      endTime: null,
      text,
    }));

  return { isSynced: false, lines: plainLines };
}

export function formatTimeTag(seconds) {
  if (seconds == null || Number.isNaN(seconds) || seconds < 0) return '[00:00.00]';
  const min = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  const cs = Math.floor((seconds % 1) * 100);
  return `[${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

export function formatDisplayTime(seconds = 0) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const min = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${min}:${String(sec).padStart(2, '0')}`;
}

export function formatDetailedTime(seconds = 0) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const min = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${tenths}`;
}

export function exportToLrc(lines = [], metadata = {}) {
  const header = [];
  if (metadata.title) header.push(`[ti:${metadata.title}]`);
  if (metadata.artist) header.push(`[ar:${metadata.artist}]`);
  if (metadata.album) header.push(`[al:${metadata.album}]`);

  const body = lines
    .filter((l) => l.text && l.time !== null && l.time !== undefined)
    .map((l) => `${formatTimeTag(l.time)} ${l.text}`);

  return [...header, ...body].join('\n');
}
