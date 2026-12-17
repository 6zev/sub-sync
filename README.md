# stremio-sub-sync

Addon Stremio nhận vào **link addon stream** và **link addon sub**, rồi tự động đồng bộ phụ đề từ addon sub theo timing của phụ đề nhúng trong video mà addon stream phát. Đây là bản port server-side của tính năng **AutoSync** trong [NuvioTV](https://github.com/NuvioMedia/NuvioTV) / [NuvioMobile](https://github.com/NuvioMedia/NuvioMobile).

## Chạy

```bash
node src/index.js          # http://localhost:7000
PORT=8080 node src/index.js
npm test                   # 10 tests
```

Không cần dependency, không cần ffmpeg. Node.js >= 18.

Mở `http://localhost:7000` (hoặc `/configure`) để nhập:

- **Nguồn stream** và **Nguồn phụ đề**: mỗi nhóm có thể thêm **nhiều manifest URL** (nút “+ Thêm…”, nút × để xoá). Stream từ mọi addon được gom lại (loại trùng URL) làm reference; phụ đề từ mọi addon cũng được gom lại (loại trùng id).
- **Dung sai (ms)** — mặc định **`0`** (luôn áp dụng hiệu chỉnh). Giá trị >0 giữ timing gốc khi sai số nhỏ hơn ngưỡng.
- Các tuỳ chọn khác: tìm kiếm kỹ, offset ±10 phút, căn chỉnh từng dòng, số stream tối đa, offset dự phòng, timeout.

Bấm **Tạo liên kết cài đặt** → trang kết quả hiện URL manifest, nút Copy, liên kết `stremio://` và nút **Chỉnh sửa cấu hình này**. Reconfigure hoạt động qua `/{config}/configure` hoặc `/configure?config={base64}`; form được điền sẵn config cũ. Config cũ dạng đơn (`streamAddonUrl`/`subAddonUrl`) vẫn đọc được và tự chuyển thành mảng.

File cài đặt vẫn là URL dạng `/{base64-config}/manifest.json`; copy URL này vào Stremio → Addons → Install From URL.

## Stream wrapper (không proxy video)

Addon cũng khai báo resource `stream`: khi Stremio hỏi stream, addon lấy stream từ các nguồn đã cấu hình và trả về link dạng `/{config}/go/:token` với tên có hậu tố `⚡ SubSync`. Khi user chọn stream, link này chỉ **302 redirect** tới URL gốc — video vẫn tải trực tiếp từ nguồn, không đi qua addon. Nhờ đó addon ghi nhận đúng stream user đang play và ưu tiên stream đó làm reference khi đồng bộ phụ đề (ưu tiên trong 30 phút; hết hạn thì thử các stream khác).

Để tính năng này hoạt động, hãy chọn stream có tên `⚡ SubSync` trong danh sách Stremio. Stream torrent (`infoHash`/`fileIdx`) không có `url` nên không wrap được; vẫn cần `torrentBridgeUrl`. Không chọn stream SubSync → addon rơi về cơ chế cũ: thử lần lượt các stream từ addon.

## Kiến trúc và luồng hoạt động

Stremio **không bao giờ truyền URL stream đang phát cho subtitle addon**. Request `/subtitles/:type/:id/:extra.json` chỉ có `type`, `id` (= videoId, ví dụ `tt1254207` hoặc `tt0898266:9:17`) và `extra` (`videoHash`, `videoSize`, `filename`). Vì vậy addon tự truy vấn stream addon để lấy các stream URL rồi dùng chính chúng làm nguồn tham chiếu:

```
GET /{cfg}/subtitles/:type/:id/:extra.json
    ├── upstream sub addon: GET /subtitles/:type/:id/:extra.json  -> [{id,url,lang}]
    └── upstream stream addon: GET /stream/:type/:videoId.json    -> [{url}, ...]
              └── với mỗi URL: đọc container metadata qua HTTP Range
                    ├── Matroska: Segment -> SeekHead/Info/Tracks/Cues
                    └── MP4: moov/trak/mdia/stts                  -> embedded reference cues
    ├── parse phụ đề (SRT/VTT/ASS/TTML) -> cues {start,end,text}
    ├── alignTimelines(referenceCues, subtitleCues)
    │     └── activity bitset cross-correlation + FPS scale search + delay-only validation
    ├── retimeSubtitle(): ghi lại timestamp (giữ nguyên markup/ASS style)
    └── trả về subtitle object với url = /synced/:token.srt
```

Nếu có nhiều stream/reference track, addon thử từng cái và chọn alignment có điểm cao nhất. Nếu không tìm được match đủ tin cậy, phụ đề đó bị **bỏ khỏi response** — addon chỉ trả về các phụ đề đã sync (URL `/synced/`). Nếu không có phụ đề nào sync được, response là danh sách rỗng.

## Thuật toán AutoSync đã port

Nguồn Kotlin gốc (NuvioMobile, `composeApp/src/commonMain/kotlin/com/nuvio/app/features/autosync/`):

| File gốc | File port | Vai trò |
|---|---|---|
| `AutoSyncSubtitleCueParser.kt` | `src/parser.js` | parse SRT/VTT/ASS/TTML → cue (ms) |
| `AutoSyncTimelineRetime.kt` | `src/retimer.js` | activity correlation, delay-only, affine FPS, local anchoring |
| `AutoSyncSubtitleTextRetimer.kt` | `src/writer.js` | ghi lại timestamp, giữ style/positioning |
| `EmbeddedSubtitleTimelineLoader.kt`, `Mp4SubtitleSampleTables.kt` | `src/extract.js` | đọc Cues (MKV) / stts (MP4) qua HTTP Range |

Điểm chính của thuật toán:

- **Activity timeline**: bitset các bin mà cue đang active; bin coarse `500ms`, fine `100ms`; cue duration clamp `20s`; scale chỉ xét trong `[0.94, 1.06]`.
- **Score**: `0.72 * precision + 0.28 * recall` của giao bitset, với hệ số phạt `0.85 + 0.15 * visibility` khi target chỉ hiện một phần.
- **Scale candidates**: `1.0`, các tỉ lệ FPS `25/23.976`, `23.976/25`, `25/24`, `24/25`, `24/23.976`, `23.976/24`, cộng tỉ lệ span và trimmed p10–p90 span.
- **Offset**: tìm trong `±180s` (tuỳ chọn `±600s`) trên bin `500ms`, sau đó fine-search bin `100ms` quanh vùng tie; tie-break bằng `startAgreement` (start cách <= 200ms).
- **Margin**: `bestScore − secondBestScore` với transform khác biệt >= 3000ms; ngưỡng chấp nhận `score >= 0.55`, `margin >= 0.02`.
- **Delay-only**: khi scale≈1, kiểm tra offset nhất quán trong 3 phần của phim (mỗi phần >= 0.68 và lệch <= 500ms), rồi snapping về median chính xác của `refStart − targetStart`.
- **Transform cuối**: `t' = round(t * scale + intercept)`; tuỳ chọn căn lại từng cue theo reference với median-lọc ±250ms.
- **Dung sai**: nếu `maxShiftMs <= toleranceMs` thì giữ nguyên phụ đề (không sửa file).

## Giới hạn

- Chỉ đọc **text-based** embedded subtitle timing (MKV Cues / MP4 `tx3g`/`wvtt`). PGS/DVD subtitle (bitmap) cho timing qua Cues nhưng nội dung text không đọc được — không sao vì thuật toán chỉ cần timing.
- Stream addon trả `url` http(s) thì đọc trực tiếp. Stream torrent (`infoHash` + `fileIdx`, ví dụ Torrentio không debrid) được map qua **Torrent bridge URL** trong UI: `http://127.0.0.1:11470/{infoHash}/{fileIdx}` là Stremio local server, chỉ hoạt động khi addon chạy cùng máy với Stremio. Với addon host từ xa, hãy trỏ bridge tới một resolver/proxy torrent có hỗ trợ HTTP Range, hoặc dùng addon Torrentio đã cấu hình debrid (trả `url`). Để trống field này để tắt torrent.
- Không port audio-based sync (sherpa-onnx ASR) vì đây là cơ chế on-device; dùng embedded reference là đủ cho trường hợp thông thường.
- Reference timing từ MKV Cues là ước lượng (`DEFAULT_CUE_DURATION=5s`, `MAX_INTER=4s`, `LAST=2s`) nên độ chính xác cuối cùng phụ thuộc vào chất lượng index.

## Docker / GHCR

```bash
docker build -t ghcr.io/6zev/sub-sync:latest .
docker compose up -d
# hoặc dùng image đã publish:
docker run -p 7000:7000 ghcr.io/6zev/sub-sync:latest
```

Image được build và push tự động bởi `.github/workflows/docker-publish.yml` tới `ghcr.io/6zev/sub-sync` trên mỗi push tới `main`/`master` hoặc tag `v*`. Workflow chạy `npm test` trước khi build. Cần bật quyền `packages: write` cho `GITHUB_TOKEN` trong repo (Settings → Actions → General).

## Debug

```bash
DEBUG_SUBSYNC=1 node src/index.js
```
