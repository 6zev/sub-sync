export const DEFAULT_CONFIG = {
  streamAddonUrls: [],
  subAddonUrls: [],
  toleranceMs: 0,
  thorough: true,
  wide: false,
  localAnchor: true,
  maxStreams: 4,
  fallbackOffsetMs: 0,
  timeoutMs: 15000,
  torrentBridgeUrl: 'http://127.0.0.1:11470/{infoHash}/{fileIdx}',
};

function cleanUrls(value) {
  const arr = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(arr.map((u) => String(u).trim()).filter(Boolean))];
}

function normalizeConfig(cfg) {
  const merged = { ...DEFAULT_CONFIG, ...cfg };
  const stream = cleanUrls(merged.streamAddonUrls);
  const sub = cleanUrls(merged.subAddonUrls);
  if (merged.streamAddonUrl) stream.unshift(String(merged.streamAddonUrl).trim());
  if (merged.subAddonUrl) sub.unshift(String(merged.subAddonUrl).trim());
  merged.streamAddonUrls = cleanUrls(stream);
  merged.subAddonUrls = cleanUrls(sub);
  delete merged.streamAddonUrl;
  delete merged.subAddonUrl;
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  merged.toleranceMs = num(merged.toleranceMs, 0, 0, 60000);
  merged.maxStreams = num(merged.maxStreams, 4, 1, 12);
  merged.fallbackOffsetMs = num(merged.fallbackOffsetMs, 0, -600000, 600000);
  merged.timeoutMs = num(merged.timeoutMs, 15000, 1000, 60000);
  merged.thorough = merged.thorough !== false;
  merged.wide = !!merged.wide;
  merged.localAnchor = merged.localAnchor !== false;
  merged.torrentBridgeUrl = typeof merged.torrentBridgeUrl === 'string'
    ? merged.torrentBridgeUrl.trim()
    : DEFAULT_CONFIG.torrentBridgeUrl;
  return merged;
}

export function encodeConfig(cfg) {
  return Buffer.from(JSON.stringify(normalizeConfig(cfg)), 'utf8').toString('base64url');
}

export function decodeConfig(raw) {
  if (!raw) return null;
  try {
    const cfg = normalizeConfig(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (!cfg.streamAddonUrls.length || !cfg.subAddonUrls.length) return null;
    return cfg;
  } catch {
    return null;
  }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

export function configPage(publicUrl, cfg = DEFAULT_CONFIG, reconfigure = false) {
  const action = `${publicUrl.replace(/\/+$/, '')}/install`;
  const initial = safeJson({
    streamAddonUrls: cfg.streamAddonUrls?.length ? cfg.streamAddonUrls : [''],
    subAddonUrls: cfg.subAddonUrls?.length ? cfg.subAddonUrls : [''],
  });
  const toggle = (name, label, hint, checked) => `
    <label class="toggle"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}>
      <span class="track"></span><span><strong>${label}</strong><small>${hint}</small></span></label>`;

  return `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sub Sync — Cấu hình addon</title>
<style>
:root{--bg:#0d1020;--card:#171b31;--card2:#1e2340;--line:#2c3357;--text:#eef1ff;--muted:#9aa3c7;--accent:#7c6cff;--accent2:#38d6b0}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,Segoe UI,sans-serif;background:radial-gradient(1000px 500px at 10% -10%,#262257 0%,transparent 60%),var(--bg);color:var(--text);min-height:100vh}
.wrap{max-width:880px;margin:0 auto;padding:36px 20px 60px}
.hero{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:26px}
.brand{display:flex;align-items:center;gap:16px}
.logo{width:54px;height:54px;border-radius:16px;display:grid;place-items:center;font-size:26px;font-weight:800;background:linear-gradient(135deg,var(--accent),var(--accent2));box-shadow:0 10px 30px #7c6cff55}
h1{font-size:26px;margin:0;letter-spacing:-.5px}.hero p{margin:3px 0 0;color:var(--muted);font-size:14px}
.pill{font-size:12px;padding:6px 12px;border:1px solid var(--line);border-radius:99px;color:var(--muted);white-space:nowrap}
.notice{border:1px solid #7c6cff66;background:#7c6cff18;color:#d8d2ff;padding:12px 16px;border-radius:12px;margin-bottom:18px;font-size:14px}
.card{background:linear-gradient(180deg,var(--card),var(--card2));border:1px solid var(--line);border-radius:18px;padding:22px;margin-bottom:18px;box-shadow:0 18px 40px #0003}
.card-head{display:flex;gap:14px;align-items:flex-start;margin-bottom:18px}.num{flex:none;width:30px;height:30px;border-radius:9px;background:#ffffff12;display:grid;place-items:center;font-weight:700;color:var(--accent2)}
.card-head h2{font-size:17px;margin:2px 0}.card-head p{margin:2px 0 0;color:var(--muted);font-size:13px}
.row{display:flex;gap:8px;margin-bottom:10px}
input[type=url],input[type=number]{flex:1;min-width:0;background:#0e1226;border:1px solid var(--line);border-radius:10px;color:var(--text);padding:11px 13px;font-size:14px;outline:none}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px #7c6cff22}
button{font:inherit;cursor:pointer;border:0;border-radius:10px;padding:10px 15px;font-weight:600}
.add{background:#ffffff0d;color:var(--accent2);border:1px dashed var(--line)}.add:hover{background:#ffffff18}
.del{flex:none;background:#3a2340;color:#ff9bb5;width:42px}.del:hover{background:#5a2b46}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px}
.field label{display:block;font-weight:600;font-size:13px;margin-bottom:6px}.field small{display:block;color:var(--muted);font-size:12px;margin-top:5px}
.toggles{display:grid;gap:12px;margin-top:18px}
.toggle{display:flex;align-items:flex-start;gap:12px;cursor:pointer;padding:11px 13px;border-radius:12px;background:#0e1226;border:1px solid var(--line)}
.toggle input{position:absolute;opacity:0;pointer-events:none}.track{flex:none;width:38px;height:22px;border-radius:99px;background:#3a4166;position:relative;transition:.2s}
.track:after{content:'';position:absolute;width:16px;height:16px;border-radius:50%;background:#fff;top:3px;left:3px;transition:.2s}
.toggle input:checked + .track{background:var(--accent)}.toggle input:checked + .track:after{left:19px}
.toggle strong{font-size:14px}.toggle small{display:block;color:var(--muted);font-size:12px}
.actions{display:flex;justify-content:flex-end;margin-top:24px}
.primary{background:linear-gradient(135deg,var(--accent),#9b6cff);color:#fff;font-size:16px;padding:13px 26px;box-shadow:0 10px 24px #7c6cff44}
.primary:hover{filter:brightness(1.1)}
footer{text-align:center;color:var(--muted);font-size:12px;margin-top:28px}
.box{background:#0e1226;border:1px solid var(--line);border-radius:12px;padding:14px;word-break:break-all;font:13px/1.6 ui-monospace,monospace;color:#cdd5ff;user-select:all}
.linkrow{display:flex;gap:8px;margin:18px 0}
.secondary{background:#ffffff12;color:var(--text);text-decoration:none;display:inline-block}
@media(max-width:600px){.hero{flex-direction:column;align-items:flex-start}.wrap{padding:22px 14px 40px}.card{padding:16px}}
</style></head><body><div class="wrap">
<header class="hero"><div class="brand"><div class="logo">S↔</div><div><h1>Sub Sync</h1><p>Phụ đề addon được căn chỉnh theo timing của video bạn phát</p></div></div><span class="pill">Stremio addon</span></header>
${reconfigure ? `<div class="notice">Bạn đang chỉnh sửa cấu hình đã cài đặt. Lưu lại để tạo liên kết mới, hoặc <a href="${esc(publicUrl)}/configure" style="color:#fff">đặt lại từ đầu</a>.</div>` : ''}
<form id="cfg" action="${esc(action)}" method="get">
<section class="card"><div class="card-head"><span class="num">1</span><div><h2>Nguồn stream</h2><p>Một hoặc nhiều addon cung cấp link video. Addon trả lại stream dạng wrapper (tên có <strong>⚡ SubSync</strong>) — hãy chọn stream đó trong Stremio để addon biết chính xác video bạn play. Video vẫn tải trực tiếp từ nguồn, chỉ đi qua một redirect nhẹ.</p></div></div>
<div id="streamList" class="rows"></div><button type="button" class="add" data-add="stream">+ Thêm nguồn stream</button></section>
<section class="card"><div class="card-head"><span class="num">2</span><div><h2>Nguồn phụ đề</h2><p>Một hoặc nhiều addon cung cấp phụ đề cần đồng bộ. Mọi phụ đề tìm được sẽ được thử căn chỉnh.</p></div></div>
<div id="subList" class="rows"></div><button type="button" class="add" data-add="sub">+ Thêm nguồn phụ đề</button></section>
<section class="card"><div class="card-head"><span class="num">3</span><div><h2>Tùy chọn nâng cao</h2><p>Để mặc định nếu không chắc chắn.</p></div></div>
<div class="grid">
<div class="field"><label for="toleranceMs">Dung sai (ms)</label><input id="toleranceMs" name="toleranceMs" type="number" min="0" max="60000" value="${esc(cfg.toleranceMs)}"><small>0 = luôn áp dụng hiệu chỉnh (mặc định). Lớn hơn 0 = giữ timing gốc nếu sai số nhỏ hơn ngưỡng.</small></div>
<div class="field"><label for="maxStreams">Số stream tối đa</label><input id="maxStreams" name="maxStreams" type="number" min="1" max="12" value="${esc(cfg.maxStreams)}"><small>Số stream đầu tiên được dùng làm reference.</small></div>
<div class="field"><label for="fallbackOffsetMs">Offset chỉnh tay (ms)</label><input id="fallbackOffsetMs" name="fallbackOffsetMs" type="number" value="${esc(cfg.fallbackOffsetMs)}"><small>Cộng thêm vào kết quả auto (dùng để bù phần lệch lớn). Không có reference thì đây là offset duy nhất.</small></div>
<div class="field"><label for="timeoutMs">Timeout (ms)</label><input id="timeoutMs" name="timeoutMs" type="number" min="1000" max="60000" value="${esc(cfg.timeoutMs)}"><small>Thời gian chờ tải mỗi phụ đề.</small></div>
<div class="field"><label for="torrentBridgeUrl">Torrent bridge URL</label><input id="torrentBridgeUrl" name="torrentBridgeUrl" type="text" value="${esc(cfg.torrentBridgeUrl)}"><small>Map <code>{infoHash}</code>/<code>{fileIdx}</code> thành http:// để đọc torrent. Mặc định là Stremio local server (chỉ hoạt động khi addon chạy cùng máy với Stremio). Để trống để tắt.</small></div>
</div><div class="toggles">
${toggle('thorough', 'Tìm kiếm kỹ', 'Thử mọi reference thay vì dừng ở match đầu tiên đủ tốt.', cfg.thorough)}
${toggle('wide', 'Tìm offset ±15 phút', 'Mở rộng vùng tìm offset (mặc định ±3 phút).', cfg.wide)}
${toggle('localAnchor', 'Căn chỉnh từng dòng', 'Khớp từng câu với phụ đề nhúng (có thể chậm hơn).', cfg.localAnchor)}
</div></section>
<div class="actions"><button type="submit" class="primary">Tạo liên kết cài đặt →</button></div></form>
<footer>Sub Sync · đồng bộ dựa trên timing phụ đề nhúng, không cần ffmpeg</footer></div>
<script>
const initial = ${initial};
function addRow(kind, value) {
  const list = document.getElementById(kind + 'List');
  const row = document.createElement('div');
  row.className = 'row';
  const input = document.createElement('input');
  input.type = 'url';
  input.name = kind + 'AddonUrls';
  input.placeholder = kind === 'stream' ? 'https://example.com/stream/manifest.json' : 'https://example.com/subtitles/manifest.json';
  input.value = value || '';
  input.required = true;
  const del = document.createElement('button');
  del.type = 'button'; del.className = 'del'; del.textContent = '×';
  del.title = 'Xóa nguồn này';
  del.onclick = () => { if (list.children.length > 1) row.remove(); else input.value = ''; };
  row.append(input, del);
  list.append(row);
}
initial.streamAddonUrls.forEach(v => addRow('stream', v));
initial.subAddonUrls.forEach(v => addRow('sub', v));
document.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => addRow(btn.dataset.add, ''));
</script></body></html>`;
}

export function installPage(publicUrl, token) {
  const url = `${publicUrl.replace(/\/+$/, '')}/${token}/manifest.json`;
  const stremio = `stremio://${url.replace(/^https?:\/\//, '')}`;
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sub Sync — Liên kết cài đặt</title><style>
body{margin:0;font:15px/1.55 system-ui,sans-serif;background:#0d1020;color:#eef1ff;min-height:100vh;display:grid;place-items:center;padding:24px}
.card{width:min(680px,100%);background:linear-gradient(180deg,#171b31,#1e2340);border:1px solid #2c3357;border-radius:18px;padding:30px;text-align:center}
h1{font-size:24px;margin:8px 0}p{color:#9aa3c7}.box{background:#0e1226;border:1px solid #2c3357;border-radius:12px;padding:14px;word-break:break-all;font:13px/1.6 ui-monospace,monospace;color:#cdd5ff;text-align:left;user-select:all}
.row{display:flex;gap:8px;margin:18px 0}a,button{font:inherit;cursor:pointer;text-decoration:none;border:0;border-radius:10px;padding:11px 16px;font-weight:600;display:inline-block}
.install{background:linear-gradient(135deg,#7c6cff,#9b6cff);color:#fff}.ghost{background:#ffffff12;color:#eef1ff}
</style></head><body><div class="card"><div style="font-size:40px">✓</div><h1>Đã tạo liên kết addon</h1>
<p>Dán liên kết này vào <strong>Stremio → Addons → Install From URL</strong>.</p>
<div class="box" id="url">${esc(url)}</div>
<div class="row"><button class="install" onclick="navigator.clipboard.writeText(document.getElementById('url').textContent).then(()=>this.textContent='Đã copy')">Copy liên kết</button>
<a class="install" href="${esc(stremio)}">Mở trong Stremio</a></div>
<a class="ghost" href="${esc(publicUrl)}/configure?config=${esc(token)}">Chỉnh sửa cấu hình này</a></div></body></html>`;
}
