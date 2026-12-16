// Ported from NuvioMobile AutoSyncSubtitleTextRetimer (commonMain).
// Rewrites only timestamps; styling, positioning and markup stay untouched.

import { cleanText, parseTimestampMs } from './parser.js';

function formatTs(ms, hasHours, sep) {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const milli = ms % 1000;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const frac = String(milli).padStart(3, '0');
  return (hasHours || h > 0 ? `${String(h).padStart(2, '0')}:` : '') + `${mm}:${ss}${sep}${frac}`;
}

function formatAss(ms) {
  ms = Math.max(0, Math.round(ms));
  const cs = Math.round(ms / 10);
  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function parseTimingLine(line) {
  const arrow = line.indexOf('-->');
  if (arrow < 0) return null;
  const left = line.slice(0, arrow).trim();
  const rightRaw = line.slice(arrow + 3).trim();
  const right = rightRaw.split(/\s/)[0];
  const start = parseTimestampMs(left);
  const end = parseTimestampMs(right);
  if (start == null || end == null) return null;
  const hasHours = (left.match(/:/g) || []).length >= 2;
  const sep = left.includes('.') ? '.' : ',';
  return { start, end, hasHoursL: hasHours, sepL: sep,
    hasHoursR: (right.match(/:/g) || []).length >= 2, sepR: right.includes('.') ? '.' : ',',
    leftStart: line.indexOf(left), leftEnd: line.indexOf(left) + left.length,
    rightStart: line.indexOf(right, arrow), rightEnd: line.indexOf(right, arrow) + right.length };
}

function retimeTimingLines(text, mapStart, mapEnd) {
  const lines = text.split('\n');
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const t = parseTimingLine(lines[i]);
    if (!t) continue;
    const start = Math.round(mapStart(t.start));
    const end = Math.max(start + 1, Math.round(mapEnd(t.end)));
    entries.push({ line: i, ...t, newStart: start, newEnd: end });
  }
  if (!entries.length) return null;
  for (let i = 0; i + 1 < entries.length; i++) {
    const cur = entries[i], next = entries[i + 1];
    if (cur.end > next.start && next.start > cur.start) cur.newEnd = next.newStart;
  }
  for (const e of entries) {
    const line = lines[e.line];
    const before = line.slice(0, e.leftStart);
    const middle = line.slice(e.leftEnd, e.rightStart);
    const after = line.slice(e.rightEnd);
    lines[e.line] = before + formatTs(e.newStart, e.hasHoursL, e.sepL) + middle +
      formatTs(e.newEnd, e.hasHoursR, e.sepR) + after;
  }
  return lines.join('\n');
}

function retimeAss(text, mapStart, mapEnd) {
  const lines = text.split('\n');
  let inEvents = false;
  let fields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
  let rewritten = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trim = line.trim();
    if (/^\[.*\]$/.test(trim)) { inEvents = trim.toLowerCase() === '[events]'; continue; }
    if (!inEvents) continue;
    if (/^Format:/i.test(trim)) {
      const f = trim.slice(7).split(',').map((x) => x.trim());
      if (f.length) fields = f;
    } else if (/^Dialogue:/i.test(trim)) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const payload = line.slice(colon + 1);
      const parts = splitAssFieldsForWriter(payload, fields.length);
      const si = fields.findIndex((x) => /^start$/i.test(x));
      const ei = fields.findIndex((x) => /^end$/i.test(x));
      if (si < 0 || ei < 0 || parts.length <= Math.max(si, ei)) continue;
      const start = parseTimestampMs(parts[si]);
      const end = parseTimestampMs(parts[ei]);
      if (start == null || end == null) continue;
      const newStart = Math.round(mapStart(start));
      const newEnd = Math.max(newStart + 10, Math.round(mapEnd(end)));
      if (si < ei) {
        parts[si] = formatAss(newStart);
        parts[ei] = formatAss(newEnd);
      } else {
        parts[ei] = formatAss(newEnd);
        parts[si] = formatAss(newStart);
      }
      lines[i] = line.slice(0, colon + 1) + parts.join(',');
      rewritten++;
    }
  }
  return rewritten ? lines.join('\n') : null;
}

function splitAssFieldsForWriter(payload, count) {
  const out = [];
  let start = 0;
  for (let n = 0; n < count - 1; n++) {
    const comma = payload.indexOf(',', start);
    if (comma < 0) break;
    out.push(payload.slice(start, comma));
    start = comma + 1;
  }
  out.push(payload.slice(start));
  return out;
}

export function cuesToSrt(cues) {
  return cues.map((cue, i) => {
    const s = formatTs(cue.start, true, ',');
    const e = formatTs(cue.end, true, ',');
    return `${i + 1}\n${s} --> ${e}\n${cue.text || ''}\n`;
  }).join('\n');
}

export function retimeSubtitle(body, format, mapStart, mapEnd) {
  const text = cleanText(body);
  if (format === 'ass' || /^[\s\S]{0,200000}?^\[Events\]\s*$/im.test(text)) {
    return { body: retimeAss(text, mapStart, mapEnd) || text, format: 'ass' };
  }
  if (format === 'ttml' || /<tt[\s>]/i.test(text.slice(0, 512))) {
    return { body: null, format: 'srt' };
  }
  return { body: retimeTimingLines(text, mapStart, mapEnd), format: format === 'vtt' ? 'vtt' : 'srt' };
}
