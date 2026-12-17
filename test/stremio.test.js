import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateStreamUrls } from '../src/stremio.js';

test('candidateStreamUrls maps torrent streams through bridge template', () => {
  const streams = { streams: [
    { url: 'https://debrid.test/video.mkv' },
    { infoHash: 'abc123', fileIdx: 2 },
    { infoHash: 'abc123', fileIdx: 2 },
    { infoHash: 'def456' },
  ] };
  const urls = candidateStreamUrls(streams, 'http://127.0.0.1:11470/{infoHash}/{fileIdx}');
  assert.deepEqual(urls, [
    'https://debrid.test/video.mkv',
    'http://127.0.0.1:11470/abc123/2',
    'http://127.0.0.1:11470/def456/0',
  ]);
});

test('candidateStreamUrls ignores torrent streams when bridge is empty', () => {
  const streams = { streams: [{ infoHash: 'abc123', fileIdx: 0 }] };
  assert.deepEqual(candidateStreamUrls(streams, ''), []);
});
