import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { encodeConfig, decodeConfig, configPage, installPage, DEFAULT_CONFIG } from './config.js';
import { getStreams, getSubtitles, candidateStreamUrls, parseExtra, fetchTextLimited, resolveSubtitleUrl } from './stremio.js';
import { extractEmbeddedTracks, bestReference } from './extract.js';
import { parseSubtitle } from './parser.js';
import { alignTimelines } from './retimer.js';
import { retimeSubtitle, cuesToSrt } from './writer.js';

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = '1.0.0';
const SYNC_DIR = process.env.SYNC_DIR || path.join(process.cwd(), 'data', 'synced');
fs.mkdirSync(SYNC_DIR, { recursive: true });

const synced = new Map();
const resultCache = new Map();
const selections = new Map();

function encodeGoToken(url, type, videoId) {
  return Buffer.from(JSON.stringify({ u: url, t: type, v: videoId }), 'utf8').toString('base64url');
}

function decodeGoToken(token) {
  try {
    const data = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    return data && /^https?:\/\//i.test(data.u) && data.t && data.v ? data : null;
  } catch {
    return null;
  }
}

function hash(s) {
  return createHash('sha256').update(s).digest('hex');
}

function cors(res, code = 200, body = '', type = 'application/json') {
  res.writeHead(code, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'public, max-age=300',
  });
  res.end(body);
}

function json(res, data, code = 200) {
  cors(res, code, JSON.stringify(data));
}

function publicBase(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function manifest(cfg) {
  const suffix = cfg ? hash(JSON.stringify(cfg)).slice(0, 8) : 'configure';
  return {
    id: `org.nuvio.subsync.${suffix}`,
    version: VERSION,
    name: 'Sub Sync (AutoSync)',
    description: 'Auto-syncs addon subtitles to the timing of the embedded subtitles in the played video.',
    types: ['movie', 'series', 'channel', 'tv'],
    resources: [
      { name: 'stream', types: ['movie', 'series', 'channel', 'tv'] },
      { name: 'subtitles', types: ['movie', 'series', 'channel', 'tv'] },
    ],
    catalogs: [],
    behaviorHints: { configurable: true, configurationRequired: !cfg },
  };
}

function storeSynced(body, ext, base) {
  const token = hash(body + Date.now() + Math.random()).slice(0, 24);
  synced.set(token, { body, ext, ts: Date.now() });
  try { fs.writeFileSync(path.join(SYNC_DIR, `${token}.${ext}`), body); } catch { /* cache only */ }
  if (synced.size > 500) {
    const oldest = [...synced.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) synced.delete(oldest[0]);
  }
  return `${base}/synced/${token}.${ext}`;
}

function selectionKey(type, videoId) {
  return `${type}|${videoId}`;
}

function rememberSelection(type, videoId, url) {
  selections.set(selectionKey(type, videoId), { url, ts: Date.now() });
  if (selections.size > 500) selections.delete(selections.keys().next().value);
}

function preferredSelection(type, videoId) {
  const item = selections.get(selectionKey(type, videoId));
  return item && Date.now() - item.ts < 30 * 60 * 1000 ? item.url : null;
}

function wrapStreams(streams, type, videoId, cfgToken, base) {
  return (streams?.streams || []).map((s) => {
    if (!s.url || !/^https?:\/\//i.test(s.url)) return s;
    const token = encodeGoToken(s.url, type, videoId);
    return { ...s, url: `${base}/${cfgToken}/go/${token}`, name: `${s.name || 'Stream'} ⚡ SubSync` };
  });
}

async function withTimeout(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

async function findReference(cfg, type, videoId, preferredUrl = null) {
  const lists = await Promise.all((cfg.streamAddonUrls || []).map((addon) =>
    withTimeout(getStreams(addon, type, videoId), 8000, { streams: [] })));
  const seen = new Set();
  const all = lists.flatMap((l) => candidateStreamUrls(l, cfg.torrentBridgeUrl))
    .filter((u) => { if (seen.has(u)) return false; seen.add(u); return true; });
  const ordered = preferredUrl ? [preferredUrl, ...all.filter((u) => u !== preferredUrl)] : all;
  const urls = ordered.slice(0, Math.max(1, cfg.maxStreams || 4));
  if (!urls.length) return [];
  const results = await Promise.allSettled(urls.map((url) =>
    withTimeout(extractEmbeddedTracks(url, {}, { timeout: 6000, totalTimeout: 10000 }), 12000, [])));
  const tracks = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return tracks.sort((a, b) => b.cues.length - a.cues.length);
}

function plainSub(sub) {
  return { ...sub, url: resolveSubtitleUrl(sub.url) };
}

async function syncSubtitle(cfg, sub, references, base, debug = null) {
  let body;
  try {
    body = await fetchTextLimited(resolveSubtitleUrl(sub.url), {}, 4 * 1024 * 1024, cfg.timeoutMs || 15000);
  } catch (e) {
    if (process.env.DEBUG_SUBSYNC) console.error('[subsync] subtitle download failed', sub.id, e.message);
    return plainSub(sub);
  }
  const parsed = parseSubtitle(body, sub.url);
  if (parsed.cues.length < 4) return plainSub(sub);
  if (!references.length) {
    if (!cfg.fallbackOffsetMs) return plainSub(sub);
    const offset = cfg.fallbackOffsetMs;
    const retimed = retimeSubtitle(body, parsed.format, (t) => t + offset, (t) => t + offset);
    const finalBody = retimed.body || cuesToSrt(parsed.cues.map((c) => ({
      start: c.start + offset, end: c.end + offset, text: c.text,
    })));
    return { ...sub, url: storeSynced(finalBody, retimed.body ? retimed.format : 'srt', base),
      label: `${sub.label || sub.lang || ''} [offset ${offset >= 0 ? '+' : ''}${offset}ms]`.trim() };
  }
  let alignment = null;
  for (const reference of references) {
    const candidate = alignTimelines(reference.cues, parsed.cues, {
      wide: !!cfg.wide,
      localAnchor: cfg.localAnchor !== false,
    });
    if (!candidate || !candidate.confident) continue;
    if (!alignment || candidate.score > alignment.score) alignment = candidate;
    if (cfg.thorough === false && candidate.score >= 0.90) break;
  }
  if (process.env.DEBUG_SUBSYNC) {
    console.error('[subsync]', sub.url, 'refs=', references.length,
      'alignment=', alignment && {
        method: alignment.method, scale: alignment.scale, intercept: alignment.intercept,
        confident: alignment.confident, reason: alignment.reason,
      });
  }
  if (!alignment) return sub;
  if (debug) debug.push({ id: sub.id, method: alignment.method,
    scale: alignment.scale, intercept: alignment.intercept, maxShift: alignment.maxShiftMs });
  const manual = cfg.fallbackOffsetMs || 0;
  if (!manual && cfg.toleranceMs > 0 && alignment.maxShiftMs <= cfg.toleranceMs) return sub;
  const mapStart = (t) => alignment.mapStart(t) + manual;
  const mapEnd = (t) => alignment.mapEnd(t) + manual;
  const retimed = retimeSubtitle(body, parsed.format, mapStart, mapEnd);
  let finalBody = retimed.body;
  let ext = retimed.format;
  if (!finalBody) {
    finalBody = cuesToSrt(parsed.cues.map((c) => ({
      start: mapStart(c.start), end: mapEnd(c.end), text: c.text,
    })));
    ext = 'srt';
  }
  return {
    ...sub,
    url: storeSynced(finalBody, ext, base),
    label: `${sub.label || sub.lang || ''} [AutoSync]`.trim(),
  };
}

async function handleSubtitles(req, res, cfg, type, id, extra, base) {
  const cacheKey = `${hash(JSON.stringify(cfg))}|${type}|${id}|${extra}`;
  const cached = resultCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 10 * 60 * 1000) return json(res, cached.data);

  const extraObj = parseExtra(extra);
  const videoId = extraObj.videoID || id;
  const [upstream, reference] = await Promise.all([
    Promise.all((cfg.subAddonUrls || []).map((addon) =>
      withTimeout(getSubtitles(addon, type, id, extra), 12000, { subtitles: [] })))
      .then((lists) => {
        const seen = new Set();
        return {
          subtitles: lists.flatMap((l) => l.subtitles || []).filter((s) => {
            const key = s.id || s.url;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
        };
      }),
    findReference(cfg, type, videoId, preferredSelection(type, videoId)),
  ]);
  const subs = upstream.subtitles || [];
  if (process.env.DEBUG_SUBSYNC) {
    console.error('[subsync] request', type, id, 'extra=', extra,
      'upstreamCount=', subs.length, 'refs=', Array.isArray(reference) ? reference.length : reference);
  }
  const debug = [];
  const out = await Promise.all(subs.map((sub) =>
    withTimeout(syncSubtitle(cfg, sub, reference || [], base, debug), cfg.timeoutMs || 15000, sub)));
  const syncedOnly = out.filter((s) => /\/synced\//.test(s.url));
  if (process.env.DEBUG_SUBSYNC) {
    console.error('[subsync] outCount=', out.length, 'syncedCount=', syncedOnly.length, JSON.stringify(debug));
  }
  const data = { subtitles: syncedOnly, cacheMaxAge: 3600 };
  resultCache.set(cacheKey, { data, ts: Date.now() });
  if (resultCache.size > 300) resultCache.delete(resultCache.keys().next().value);
  res.writeHead(200, {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'X-SubSync-Info': encodeURIComponent(JSON.stringify(debug)),
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return cors(res, 204, '');
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = decodeURIComponent(url.pathname);
  const base = publicBase(req);

  if (path === '/health') return json(res, { ok: true, version: VERSION });
  if (path === '/' || path === '/configure') {
    const cfg = decodeConfig(url.searchParams.get('config')) || DEFAULT_CONFIG;
    return cors(res, 200, configPage(base, cfg, !!url.searchParams.get('config')), 'text/html');
  }
  if (path === '/install') {
    const cfg = {
      streamAddonUrls: url.searchParams.getAll('streamAddonUrls'),
      subAddonUrls: url.searchParams.getAll('subAddonUrls'),
      toleranceMs: Number(url.searchParams.get('toleranceMs') ?? 0),
      thorough: url.searchParams.get('thorough') === 'on',
      wide: url.searchParams.get('wide') === 'on',
      localAnchor: url.searchParams.get('localAnchor') === 'on',
      fallbackOffsetMs: Number(url.searchParams.get('fallbackOffsetMs') || 0),
      maxStreams: Number(url.searchParams.get('maxStreams') || 4),
      timeoutMs: Number(url.searchParams.get('timeoutMs') || 15000),
      torrentBridgeUrl: url.searchParams.get('torrentBridgeUrl') ?? DEFAULT_CONFIG.torrentBridgeUrl,
    };
    const token = encodeConfig(cfg);
    return cors(res, 200, installPage(base, token), 'text/html');
  }

  const parts = path.split('/').filter(Boolean);
  if (parts.length === 1 && parts[0] === 'manifest.json') return json(res, manifest(null));

  if (parts.length >= 2 && parts[1] === 'configure') {
    const cfg = decodeConfig(parts[0]);
    if (!cfg) return json(res, { error: 'invalid configuration' }, 400);
    return cors(res, 200, configPage(base, cfg, true), 'text/html');
  }

  if (parts.length >= 2 && parts[1] === 'manifest.json') {
    const cfg = decodeConfig(parts[0]);
    if (!cfg) return json(res, { error: 'invalid configuration' }, 400);
    return json(res, manifest(cfg));
  }

  if (parts.length >= 3 && parts[1] === 'go') {
    const data = decodeGoToken(parts[2].replace(/\.json$/i, ''));
    if (!data) return cors(res, 404, 'Not found', 'text/plain');
    rememberSelection(data.t, data.v, data.u);
    res.writeHead(302, { Location: data.u, 'Access-Control-Allow-Origin': '*' });
    return res.end();
  }

  if (parts.length >= 4 && parts[1] === 'stream') {
    const cfg = decodeConfig(parts[0]);
    if (!cfg) return json(res, { error: 'invalid configuration' }, 400);
    const type = parts[2];
    const videoId = parts[3].replace(/\.json$/i, '');
    const lists = await Promise.all((cfg.streamAddonUrls || []).map((addon) =>
      withTimeout(getStreams(addon, type, videoId), 8000, { streams: [] })));
    if (process.env.DEBUG_SUBSYNC) console.error('[subsync] stream route', type, videoId, JSON.stringify(lists).slice(0, 300));
    const seen = new Set();
    const streams = lists.flatMap((l) => l.streams || []).filter((s) => {
      const key = s.url || `${s.infoHash || ''}:${s.fileIdx ?? 0}`;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return json(res, { streams: wrapStreams({ streams }, type, videoId, parts[0], base) });
  }

  if ((parts.length >= 2 && parts[0] === 'synced') ||
      (parts.length >= 3 && parts[1] === 'synced')) {
    const token = (parts[0] === 'synced' ? parts[1] : parts[2]).replace(/\.(srt|vtt|ass|ssa)$/i, '');
    let item = synced.get(token);
    if (!item) {
      for (const ext of ['srt', 'vtt', 'ass', 'ssa']) {
        try {
          const body = fs.readFileSync(path.join(SYNC_DIR, `${token}.${ext}`), 'utf8');
          item = { body, ext, ts: Date.now() };
          synced.set(token, item);
          break;
        } catch { /* try next */ }
      }
    }
    if (!item) return cors(res, 404, 'Not found', 'text/plain');
    const type = item.ext === 'vtt' ? 'text/vtt' : item.ext === 'ass' ? 'text/x-ass' : 'application/x-subrip';
    return cors(res, 200, item.body, type);
  }

  if (parts.length >= 4 && ['subtitles', 'subtitle'].includes(parts[1])) {
    const cfg = decodeConfig(parts[0]);
    if (!cfg) return json(res, { error: 'invalid configuration' }, 400);
    const type = parts[2];
    const id = parts[3].replace(/\.json$/i, '');
    const extra = parts.slice(4).join('/').replace(/\.json$/i, '');
    return handleSubtitles(req, res, cfg, type, id, extra, base);
  }

  return json(res, { error: 'not found' }, 404);
});

export { server };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(PORT, HOST, () => {
    console.log(`stremio-sub-sync listening on http://${HOST}:${PORT}`);
  });
}
