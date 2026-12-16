import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitle, parseTimestampMs } from '../src/parser.js';
import { retimeSubtitle, cuesToSrt } from '../src/writer.js';
import { alignTimelines } from '../src/retimer.js';

function cuesFrom(starts, dur = 2500) {
  return starts.map((s, i) => ({ start: s, end: s + dur, text: `line ${i}` }));
}

function irregularStarts(count, seed = 1, step = 4000) {
  let x = seed;
  const out = [10000];
  for (let i = 1; i < count; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out.push(out[i - 1] + Math.round(step * (0.4 + (x % 1000) / 1000)));
  }
  return out;
}

test('parseTimestampMs handles SRT/VTT/ASS/TTML forms', () => {
  assert.equal(parseTimestampMs('00:00:01,250'), 1250);
  assert.equal(parseTimestampMs('01:02:03.400'), 3723400);
  assert.equal(parseTimestampMs('0:04:05.06'), 245060);
  assert.equal(parseTimestampMs('1.5s'), 1500);
  assert.equal(parseTimestampMs('250ms'), 250);
});

test('parseSubtitle parses SRT', () => {
  const srt = `1\n00:00:01,000 --> 00:00:03,500\nHello <i>world</i>\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line\n`;
  const { format, cues } = parseSubtitle(srt, 'test.srt');
  assert.equal(format, 'srt');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1000);
  assert.equal(cues[0].end, 3500);
  assert.equal(cues[0].text, 'Hello world');
});

test('parseSubtitle parses WEBVTT and ASS', () => {
  const vtt = `WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\n\n00:04.000 --> 00:06.000\nSecond\n`;
  const v = parseSubtitle(vtt, 'test.vtt');
  assert.equal(v.format, 'vtt');
  assert.equal(v.cues.length, 2);
  const ass = `[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\i1}Hello\\Nworld\n`;
  const a = parseSubtitle(ass, 'test.ass');
  assert.equal(a.format, 'ass');
  assert.equal(a.cues.length, 1);
  assert.equal(a.cues[0].start, 1000);
  assert.ok(a.cues[0].text.includes('Hello'));
});

test('retimeSubtitle rewrites only timestamps and preserves markup', () => {
  const srt = `1\n00:00:01,000 --> 00:00:03,500 position:50%\n<i>Hello</i>\n`;
  const out = retimeSubtitle(srt, 'srt', (t) => t + 2500, (t) => t + 2500);
  assert.match(out.body, /00:00:03,500 --> 00:00:06,000 position:50%/);
  assert.match(out.body, /<i>Hello<\/i>/);
});

test('cuesToSrt produces valid output', () => {
  const srt = cuesToSrt([{ start: 1000, end: 3000, text: 'Hi' }]);
  assert.match(srt, /00:00:01,000 --> 00:00:03,000/);
});

test('alignTimelines finds a constant offset', () => {
  const starts = irregularStarts(80, 7);
  const ref = cuesFrom(starts);
  const target = cuesFrom(starts.map((s) => s + 2300));
  const r = alignTimelines(ref, target);
  assert.ok(r, 'alignment should be found');
  assert.ok(r.confident, `expected confident, got ${r.reason}`);
  assert.ok(Math.abs((r.scale - 1) * 20000 + r.intercept + 2300) < 400,
    `expected ~-2300ms correction, got scale=${r.scale} intercept=${r.intercept}`);
  assert.ok(Math.abs(r.mapStart(10000 + 2300) - 10000) < 400);
});

test('alignTimelines finds an fps scale mismatch', () => {
  const starts = irregularStarts(100, 11, 3000);
  const ref = cuesFrom(starts);
  const scale = 24 / 25;
  const target = cuesFrom(starts.map((s) => Math.round(s / scale) + 1200));
  const r = alignTimelines(ref, target);
  assert.ok(r, 'alignment should be found');
  assert.ok(r.confident, `expected confident, got ${r.reason}`);
  assert.ok(Math.abs(r.scale - scale) < 0.01, `expected scale ~${scale}, got ${r.scale}`);
  assert.ok(Math.abs(r.mapStart(target[50].start) - ref[50].start) < 600,
    'midpoint should land near reference');
});

test('alignTimelines rejects unrelated timelines', () => {
  const ref = cuesFrom(Array.from({ length: 60 }, (_, i) => i * 5000));
  const target = cuesFrom(Array.from({ length: 9 }, (_, i) => i * 20000));
  const r = alignTimelines(ref, target);
  assert.ok(!r || !r.confident);
});
