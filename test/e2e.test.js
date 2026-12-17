import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { encodeConfig } from '../src/config.js';
import { server } from '../src/index.js';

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
  return Buffer.concat([Buffer.from(hex.match(/../g).map((b) => parseInt(b, 16))), sizeVint(data.length), data]);
}
function u(v, len) {
  const o = [];
  for (let i = len - 1; i >= 0; i--) o.push(Math.floor(v / Math.pow(256, i)) & 255);
  return Buffer.from(o);
}
function makeMkv(times) {
  const info = elm('0x1549A966', elm('0x2AD7B1', u(1000000, 3)));
  const track = elm('0xAE', Buffer.concat([elm('0xD7', u(1, 1)), elm('0x83', u(17, 1)), elm('0x86', Buffer.from('S_TEXT/UTF8'))]));
  const tracks = elm('0x1654AE6B', track);
  const points = times.map((t) => elm('0xBB', Buffer.concat([elm('0xB3', u(t, 4)), elm('0xB7', elm('0xF7', u(1, 1)))])));
  return elm('0x18538067', Buffer.concat([info, tracks, elm('0x1C53BB6B', Buffer.concat(points))]));
}
function startServer(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}
function close(s) { s.closeAllConnections?.(); return new Promise((r) => s.close(r)); }
function getJson(url) { return fetch(url).then((r) => r.json()); }

test('end-to-end: addon returns synced subtitle URL with corrected timestamps', async (t) => {
  const times = [1000, 3500, 7000, 11000, 16000, 22000, 28000, 34000, 41000, 48000,
    56000, 64000, 72000, 80000, 89000, 98000, 107000, 116000, 125000, 134000];
  const mkv = makeMkv(times);
  const videoServer = await startServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (m) {
      const start = Number(m[1]), end = Math.min(Number(m[2]), mkv.length - 1);
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${mkv.length}` });
      res.end(mkv.subarray(start, end + 1));
    } else { res.writeHead(200); res.end(mkv); }
  });
  t.after(() => close(videoServer));
  const videoUrl = `http://127.0.0.1:${videoServer.address().port}/video.mkv`;

  const offset = 2300;
  const srt = times.map((ms, i) => {
    const s = ms + offset, e = s + 2000;
    const fmt = (t) => `00:${String(Math.floor(t / 60000)).padStart(2, '0')}:${String(Math.floor(t / 1000) % 60).padStart(2, '0')},${String(t % 1000).padStart(3, '0')}`;
    return `${i + 1}\n${fmt(s)} --> ${fmt(e)}\nLine ${i}\n`;
  }).join('\n');

  const upstreamSubPaths = [];
  const subServer = await startServer((req, res) => {
    upstreamSubPaths.push(req.url);
    if (req.url === '/sub.srt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(srt); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ subtitles: [
      { id: 'en', lang: 'en', url: `http://127.0.0.1:${subServer.address().port}/sub.srt` },
      { id: 'broken', lang: 'en', url: `http://127.0.0.1:${subServer.address().port}/missing.srt` },
    ] }));
  });
  t.after(() => close(subServer));
  const subAddon = `http://127.0.0.1:${subServer.address().port}`;

  let upstreamStreamPath = '';
  const streamServer = await startServer((req, res) => {
    upstreamStreamPath = req.url;    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ streams: [{ name: 'test', url: videoUrl }] }));
  });
  t.after(() => close(streamServer));
  const streamAddon = `http://127.0.0.1:${streamServer.address().port}`;

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cfg = encodeConfig({ streamAddonUrls: [`${streamAddon}/manifest.json`], subAddonUrls: [`${subAddon}/manifest.json`], toleranceMs: 0, maxStreams: 2 });

  const manifest = await getJson(`${base}/${cfg}/manifest.json`);
  assert.equal(manifest.name, 'Sub Sync (AutoSync)');
  assert.ok(manifest.resources.some((r) => r.name === 'subtitles'));
  assert.ok(manifest.resources.some((r) => r.name === 'stream'));

  const wrapped = await getJson(`${base}/${cfg}/stream/movie/tt123.json`);
  assert.equal(wrapped.streams.length, 1);
  assert.match(wrapped.streams[0].url, /\/go\//);
  const goToken = wrapped.streams[0].url.split('/go/')[1];
  assert.equal(JSON.parse(Buffer.from(goToken, 'base64url').toString()).u, videoUrl);
  const redirect = await fetch(wrapped.streams[0].url, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), videoUrl);

  const result = await getJson(`${base}/${cfg}/subtitles/movie/tt123.json`);
  assert.ok(upstreamSubPaths.some((p) => p.startsWith('/subtitles/movie/tt123')),
    `bad upstream sub paths: ${upstreamSubPaths}`);
  assert.ok(upstreamStreamPath.startsWith('/stream/movie/tt123'), `bad upstream stream path: ${upstreamStreamPath}`);
  assert.equal(result.subtitles.length, 1);
  assert.match(result.subtitles[0].url, /\/synced\//);
  const syncedBody = await fetch(result.subtitles[0].url).then((r) => r.text());
  const first = /00:00:01,000/.test(syncedBody);
  assert.ok(first, `expected first cue at 00:00:01,000, got:\n${syncedBody.slice(0, 120)}`);
});
