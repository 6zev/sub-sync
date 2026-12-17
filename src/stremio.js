const DEFAULT_HEADERS = {
  'User-Agent': 'stremio-sub-sync/1.0',
  'Accept': '*/*',
};

export async function fetchJson(url, timeoutMs = 10000) {
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

export async function fetchTextLimited(url, headers = {}, maxBytes = 4 * 1024 * 1024, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 900));
    return fetchTextLimited(url, headers, maxBytes, timeoutMs);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('subtitle response too large');
  const contentType = res.headers.get('content-type') || '';
  let charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim();
  if (!charset) {
    if (buf[0] === 0xFF && buf[1] === 0xFE) charset = 'utf16le';
    else if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) charset = 'utf8';
    else charset = 'utf8';
  }
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

function trimSlash(url) {
  return String(url)
    .replace(/^stremio:\/\//i, 'https://')
    .replace(/\/+$/, '')
    .replace(/\/manifest\.json$/i, '');
}

export async function getStreams(streamAddonUrl, type, videoId) {
  const url = `${trimSlash(streamAddonUrl)}/stream/${encodeURIComponent(type)}/${encodeURIComponent(videoId)}.json`;
  try {
    return await fetchJson(url);
  } catch {
    return { streams: [] };
  }
}

export async function getSubtitles(subAddonUrl, type, id, extra = '') {
  const base = trimSlash(subAddonUrl);
  const typePart = encodeURIComponent(type);
  const idPart = encodeURIComponent(id);
  const urls = extra
    ? [`${base}/subtitles/${typePart}/${idPart}/${extra}.json`, `${base}/subtitle/${typePart}/${idPart}/${extra}.json`]
    : [`${base}/subtitles/${typePart}/${idPart}.json`, `${base}/subtitle/${typePart}/${idPart}.json`];
  for (const url of urls) {
    try {
      const data = await fetchJson(url);
      if (data && Array.isArray(data.subtitles)) return data;
    } catch { /* try next path */ }
  }
  return { subtitles: [] };
}

export function resolveSubtitleUrl(url) {
  try {
    const parsed = new URL(url);
    const from = parsed.searchParams.get('from');
    if (from && /^https?:\/\//i.test(from)) return from;
  } catch { /* keep original */ }
  return url;
}

export function streamUrls(streams) {
  return (streams?.streams || [])
    .map((s) => s.url)
    .filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
}

export function candidateStreamUrls(streams, bridgeTemplate = '') {
  const out = [];
  const seen = new Set();
  const add = (u) => {
    if (typeof u === 'string' && /^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  };
  for (const s of streams?.streams || []) {
    add(s.url);
    if (s.infoHash && bridgeTemplate) {
      add(String(bridgeTemplate)
        .replace(/\{infoHash\}/gi, encodeURIComponent(s.infoHash))
        .replace(/\{fileIdx\}/gi, encodeURIComponent(String(s.fileIdx ?? 0))));
    }
  }
  return out;
}

export function parseExtra(extra) {
  if (!extra) return {};
  const raw = decodeURIComponent(extra);
  const out = {};
  for (const part of raw.split('&')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return out;
}
