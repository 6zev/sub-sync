// Ported from NuvioMobile AutoSyncSubtitleCueParser (commonMain):
// composeApp/src/commonMain/kotlin/com/nuvio/app/features/autosync/AutoSyncSubtitleCueParser.kt
// Cue times are milliseconds; text is normalized for robust matching.

export function cleanText(raw) {
  if (raw.indexOf('\uFEFF') < 0 && raw.indexOf('\r') < 0) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\uFEFF') continue;
    if (ch === '\r') {
      out += '\n';
      if (raw[i + 1] === '\n') i++;
    } else {
      out += ch;
    }
  }
  return out;
}

export function detectFormat(text, sourceUrl = '') {
  const path = sourceUrl.split('?')[0].split('#')[0].toLowerCase();
  const head = text.slice(0, Math.min(512, text.length));
  if (/\.(vtt|webvtt)$/.test(path) || /^\s*WEBVTT\b/.test(text)) return 'vtt';
  if (/\.(ass|ssa)$/.test(path) || /^[\s\S]{0,200000}?^\[Events\]\s*$/im.test(text)) return 'ass';
  if (/\.(ttml|dfxp|xml)$/.test(path) || /<tt[\s>]/i.test(head)) return 'ttml';
  return 'srt';
}

function padFraction(frac) {
  if (!frac) return 0;
  if (frac.length === 1) return Number(frac) * 100;
  if (frac.length === 2) return Number(frac) * 10;
  return Number(frac.slice(0, 3));
}

export function parseTimestampMs(raw, frameRate = 30) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  let m = /^(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s);
  if (m) {
    return Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 + padFraction(m[4]);
  }
  m = /^(\d+):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s);
  if (m) return Number(m[1]) * 60000 + Number(m[2]) * 1000 + padFraction(m[3]);
  m = /^(\d+):(\d{1,2}):(\d{1,2}):(\d{1,3})$/.exec(s);
  if (m) {
    return Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 +
      Math.round((Number(m[4]) / frameRate) * 1000);
  }
  m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/i.exec(s);
  if (m) {
    const v = Number(m[1]);
    const mult = { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2].toLowerCase()];
    return Math.max(0, Math.round(v * mult));
  }
  return null;
}

function splitArrow(line) {
  const idx = line.indexOf('-->');
  if (idx < 0) return null;
  return [line.slice(0, idx).trim(), line.slice(idx + 3).trim()];
}

export function normalizeCueText(s) {
  return String(s)
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\\N|\\n/g, ' ')
    .replace(/\\h/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseSrt(text) {
  const lines = text.split('\n');
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    let line = lines[i].trim();
    if (!line) { i++; continue; }
    let timeLine = line;
    if (/^\d+$/.test(line) && i + 1 < lines.length) {
      timeLine = lines[i + 1].trim();
      i++;
      if (!timeLine) continue;
    }
    const parts = splitArrow(timeLine);
    if (!parts) { i++; continue; }
    const start = parseTimestampMs(parts[0]);
    const endRaw = parts[1].split(/\s+/)[0];
    const end = parseTimestampMs(endRaw);
    i++;
    if (start == null || end == null || end <= start) continue;
    const body = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const cur = lines[i].trim();
      if (body.length > 0) {
        if (splitArrow(cur)) break;
        if (/^\d+$/.test(cur) && i + 1 < lines.length && splitArrow(lines[i + 1].trim())) break;
      }
      body.push(cur);
      i++;
    }
    const bodyText = normalizeCueText(body.join(' '));
    if (bodyText) cues.push({ start, end, text: bodyText });
  }
  return cues;
}

function parseVtt(text) {
  const lines = text.split('\n');
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    const next = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (!line) { i++; continue; }
    if (/^WEBVTT\b/.test(line)) { i++; continue; }
    let timeLine = line;
    let textPos = i + 1;
    if (!splitArrow(line)) {
      if (!splitArrow(next)) { i++; continue; }
      timeLine = next;
      textPos = i + 2;
    }
    const parts = splitArrow(timeLine);
    if (!parts) { i++; continue; }
    const start = parseTimestampMs(parts[0]);
    const end = parseTimestampMs(parts[1].split(/\s+/)[0]);
    if (start == null || end == null || end <= start) { i++; continue; }
    const body = [];
    i = textPos;
    while (i < lines.length && lines[i].trim() !== '') {
      body.push(lines[i].trim());
      i++;
    }
    const bodyText = normalizeCueText(body.join(' '));
    if (bodyText) cues.push({ start, end, text: bodyText });
  }
  return cues;
}

function splitAssFields(payload, count) {
  const out = [];
  let start = 0;
  for (let n = 0; n < count - 1; n++) {
    const comma = payload.indexOf(',', start);
    if (comma < 0) break;
    out.push(payload.slice(start, comma).trim());
    start = comma + 1;
  }
  out.push(payload.slice(start).trim());
  return out;
}

function parseAss(text) {
  const lines = text.split('\n');
  let section = '';
  let fields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
  const events = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line[0] === '[' && line[line.length - 1] === ']') {
      section = line.toLowerCase();
      continue;
    }
    if (section !== '[events]') continue;
    if (/^Format:/i.test(line)) {
      const f = line.slice(7).split(',').map((x) => x.trim());
      if (f.length) fields = f;
    } else if (/^Dialogue:/i.test(line)) {
      const parts = splitAssFields(line.slice(9), fields.length);
      const si = fields.findIndex((x) => /^start$/i.test(x));
      const ei = fields.findIndex((x) => /^end$/i.test(x));
      const ti = fields.findIndex((x) => /^text$/i.test(x));
      const start = parseTimestampMs(parts[si >= 0 ? si : 1]);
      const end = parseTimestampMs(parts[ei >= 0 ? ei : 2]);
      if (start == null || end == null || end <= start) continue;
      const raw = parts[ti >= 0 ? ti : parts.length - 1] || '';
      const body = normalizeCueText(raw);
      if (body) events.push({ start, end, text: body });
    }
  }
  events.sort((a, b) => a.start - b.start);
  return events;
}

function ttmlFrameRate(text) {
  const root = /<tt\b([^>]*)>/i.exec(text);
  const attrs = root ? root[1] : '';
  const attr = (name) => {
    const re = new RegExp('\\b(?:ttp:)?' + name + '\\s*=\\s*["\']([^"\']+)["\']', 'i');
    const m = re.exec(attrs);
    return m ? m[1] : null;
  };
  const base = Number(attr('frameRate')) || 30;
  const multRaw = attr('frameRateMultiplier');
  let mult = 1;
  if (multRaw) {
    const p = multRaw.trim().split(/\s+/);
    if (p.length === 2 && Number(p[1]) > 0) mult = Number(p[0]) / Number(p[1]);
  }
  const fps = base * mult;
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

function parseTtml(text) {
  const fps = ttmlFrameRate(text);
  const cues = [];
  const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const attrs = m[1];
    const attr = (name) => {
      const r = new RegExp('\\b' + name + '\\s*=\\s*["\']([^"\']+)["\']', 'i').exec(attrs);
      return r ? r[1] : null;
    };
    const startRaw = attr('begin') || attr('start');
    const endRaw = attr('end');
    if (!startRaw) continue;
    const start = parseTimestampMs(startRaw.split(' ')[0], fps);
    const end = endRaw ? parseTimestampMs(endRaw.split(' ')[0], fps) : start + 3000;
    if (start == null || end == null || end <= start) continue;
    const body = normalizeCueText(m[2].replace(/<br\s*\/?>/gi, ' '));
    if (body) cues.push({ start, end, text: body });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function parseSubtitle(text, sourceUrl = '') {
  const clean = cleanText(text);
  const format = detectFormat(clean, sourceUrl);
  let cues;
  switch (format) {
    case 'vtt': cues = parseVtt(clean); break;
    case 'ass': cues = parseAss(clean); break;
    case 'ttml': cues = parseTtml(clean); break;
    default: cues = parseSrt(clean);
  }
  return { format, cues: normalizeTimeline(cues) };
}

export function normalizeTimeline(cues) {
  const sorted = cues.slice().sort((a, b) => a.start - b.start);
  const out = [];
  let groupStart = 0;
  let prevStart = null;
  for (const cue of sorted) {
    if (prevStart === null || cue.start !== prevStart) {
      groupStart = out.length;
      prevStart = cue.start;
      out.push(cue);
    } else {
      const dup = out.slice(groupStart).some((x) => x.end === cue.end && x.text === cue.text);
      if (!dup) out.push(cue);
    }
  }
  return out;
}
