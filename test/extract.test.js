import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { extractEmbeddedTracks } from '../src/extract.js';

function sizeVint(value) {
  let len = 1;
  while (value >= Math.pow(2, 7 * len) - 1) len++;
  const out = [];
  for (let i = len - 1; i >= 0; i--) out.push(Math.floor(value / Math.pow(256, i)) & 0xff);
  out[0] |= 0x80 >> (len - 1);
  return Buffer.from(out);
}

function elm(idHex, data) {
  let hex = idHex.replace(/0x/g, '');
  if (hex.length % 2) hex = '0' + hex;
  const id = Buffer.from(hex.match(/../g).map((b) => parseInt(b, 16)));
  return Buffer.concat([id, sizeVint(data.length), data]);
}

function u(v, len) {
  const out = [];
  for (let i = len - 1; i >= 0; i--) out.push(Math.floor(v / Math.pow(256, i)) & 0xff);
  return Buffer.from(out);
}

function makeMkv(cueTimesMs) {
  const info = elm('0x1549A966', elm('0x2AD7B1', u(1000000, 3)));
  const track = elm('0xAE', Buffer.concat([
    elm('0xD7', u(1, 1)), elm('0x83', u(17, 1)), elm('0x86', Buffer.from('S_TEXT/UTF8')),
  ]));
  const tracks = elm('0x1654AE6B', track);
  const points = cueTimesMs.map((t) => {
    const positions = elm('0xB7', elm('0xF7', u(1, 1)));
    return elm('0xBB', Buffer.concat([elm('0xB3', u(t, 4)), positions]));
  });
  const cues = elm('0x1C53BB6B', Buffer.concat(points));
  return elm('0x18538067', Buffer.concat([info, tracks, cues]));
}

test('extractEmbeddedTracks parses Matroska Cues via Range requests', async (t) => {
  const mkv = makeMkv([1000, 3500, 7000, 11000, 16000, 22000]);
  const server = http.createServer((req, res) => {
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), mkv.length - 1);
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${mkv.length}` });
      res.end(mkv.subarray(start, end + 1));
    } else {
      res.writeHead(200);
      res.end(mkv);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}/sample.mkv`;
  const tracks = await extractEmbeddedTracks(url);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].cues.length, 6);
  assert.equal(tracks[0].cues[0].start, 1000);
  assert.equal(tracks[0].cues[1].start, 3500);
  assert.ok(tracks[0].cues[5].end > tracks[0].cues[5].start);
});
