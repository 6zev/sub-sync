export const DEFAULT_CONFIG = {
  streamAddonUrl: '',
  subAddonUrl: '',
  toleranceMs: 300,
  thorough: true,
  wide: false,
  localAnchor: true,
  maxStreams: 4,
  fallbackOffsetMs: 0,
  timeoutMs: 15000,
};

export function encodeConfig(cfg) {
  return Buffer.from(JSON.stringify({ ...DEFAULT_CONFIG, ...cfg }), 'utf8').toString('base64url');
}

export function decodeConfig(raw) {
  if (!raw) return null;
  try {
    const cfg = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!cfg.streamAddonUrl || !cfg.subAddonUrl) return null;
    return { ...DEFAULT_CONFIG, ...cfg };
  } catch {
    return null;
  }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function configPage(publicUrl, cfg = DEFAULT_CONFIG) {
  const action = `${publicUrl.replace(/\/+$/, '')}/install`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sub Sync — Configure</title>
<style>body{font:15px system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#222;background:#fafafa}
label{display:block;margin:14px 0 4px;font-weight:600}input{width:100%;box-sizing:border-box;padding:8px;border:1px solid #bbb;border-radius:6px}
button{margin-top:20px;padding:10px 18px;border:0;border-radius:6px;background:#5b49d6;color:#fff;font-weight:600;cursor:pointer}
code{background:#eee;padding:2px 5px;border-radius:4px}.hint{color:#666;font-size:13px}</style></head><body>
<h1>Sub Sync addon</h1>
<p class="hint">Auto-syncs subtitles from a subtitle addon to the timing of the video played from a stream addon.</p>
<form id="f" action="${esc(action)}" method="get">
<label>Stream addon manifest URL</label>
<input name="streamAddonUrl" required placeholder="https://example.com/stream/manifest.json" value="${esc(cfg.streamAddonUrl)}">
<div class="hint">The addon that provides the video stream. Its streams are read to locate embedded subtitle timings.</div>
<label>Subtitle addon manifest URL</label>
<input name="subAddonUrl" required placeholder="https://example.com/subtitles/manifest.json" value="${esc(cfg.subAddonUrl)}">
<div class="hint">The addon that provides the subtitles to synchronize.</div>
<label>Tolerance (ms)</label><input name="toleranceMs" type="number" min="0" max="5000" value="${esc(cfg.toleranceMs)}">
<div class="hint">Corrections smaller than this keep the original timing. 0 = always apply.</div>
<label><input type="checkbox" name="thorough" ${cfg.thorough ? 'checked' : ''} style="width:auto"> Thorough search</label>
<label><input type="checkbox" name="wide" ${cfg.wide ? 'checked' : ''} style="width:auto"> Search ±10 min offsets</label>
<label><input type="checkbox" name="localAnchor" ${cfg.localAnchor ? 'checked' : ''} style="width:auto"> Local per-line anchoring</label>
<label>Fallback offset (ms)</label><input name="fallbackOffsetMs" type="number" value="${esc(cfg.fallbackOffsetMs)}">
<div class="hint">Applied when no embedded reference could be matched. 0 = leave subtitles untouched.</div>
<button type="submit">Install addon</button></form></body></html>`;
}
