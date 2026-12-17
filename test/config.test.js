import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, encodeConfig, decodeConfig, configPage, installPage } from '../src/config.js';

test('defaults: tolerance 0 and empty source arrays', () => {
  assert.equal(DEFAULT_CONFIG.toleranceMs, 0);
  assert.match(DEFAULT_CONFIG.torrentBridgeUrl, /\{infoHash\}/);
  assert.deepEqual(DEFAULT_CONFIG.streamAddonUrls, []);
  assert.deepEqual(DEFAULT_CONFIG.subAddonUrls, []);
});

test('torrent bridge template survives encode/decode and can be disabled', () => {
  const cfg = decodeConfig(encodeConfig({
    streamAddonUrls: ['https://a.test/manifest.json'],
    subAddonUrls: ['https://s.test/manifest.json'],
    torrentBridgeUrl: 'http://bridge.test/{infoHash}/{fileIdx}',
  }));
  assert.equal(cfg.torrentBridgeUrl, 'http://bridge.test/{infoHash}/{fileIdx}');
  assert.equal(decodeConfig(encodeConfig({
    streamAddonUrls: ['https://a.test/manifest.json'],
    subAddonUrls: ['https://s.test/manifest.json'],
    torrentBridgeUrl: '',
  })).torrentBridgeUrl, '');
});

test('encode/decode preserves multiple sources, dedupes and trims', () => {
  const cfg = encodeConfig({
    streamAddonUrls: [' https://a.test/manifest.json ', 'https://b.test/manifest.json', 'https://a.test/manifest.json'],
    subAddonUrls: ['https://s1.test/manifest.json', 'https://s2.test/manifest.json'],
    toleranceMs: 0,
  });
  const decoded = decodeConfig(cfg);
  assert.deepEqual(decoded.streamAddonUrls, ['https://a.test/manifest.json', 'https://b.test/manifest.json']);
  assert.deepEqual(decoded.subAddonUrls, ['https://s1.test/manifest.json', 'https://s2.test/manifest.json']);
  assert.equal(decoded.toleranceMs, 0);
});

test('legacy singular config is normalized to arrays', () => {
  const cfg = encodeConfig({ streamAddonUrl: 'https://a.test/manifest.json', subAddonUrl: 'https://s.test/manifest.json', toleranceMs: 300 });
  const decoded = decodeConfig(cfg);
  assert.deepEqual(decoded.streamAddonUrls, ['https://a.test/manifest.json']);
  assert.deepEqual(decoded.subAddonUrls, ['https://s.test/manifest.json']);
  assert.equal(decoded.toleranceMs, 300);
  assert.equal(decoded.streamAddonUrl, undefined);
});

test('config without sources is rejected', () => {
  assert.equal(decodeConfig(encodeConfig({})), null);
});

test('config page supports multiple rows, default tolerance 0 and reconfigure notice', () => {
  const html = configPage('https://host.test', {
    ...DEFAULT_CONFIG,
    streamAddonUrls: ['https://a.test/manifest.json'],
    subAddonUrls: ['https://s.test/manifest.json'],
  }, true);
  assert.match(html, /đang chỉnh sửa cấu hình/i);
  assert.match(html, /data-add="stream"/);
  assert.match(html, /data-add="sub"/);
  assert.match(html, /name="toleranceMs"[^>]*value="0"/);
  assert.match(html, /streamAddonUrls/);
});

test('install page exposes manifest URL and stremio deep link', () => {
  const html = installPage('https://host.test', 'TOKEN');
  assert.match(html, /https:\/\/host.test\/TOKEN\/manifest.json/);
  assert.match(html, /stremio:\/\/host.test\/TOKEN\/manifest.json/);
});
