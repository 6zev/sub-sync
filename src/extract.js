// Ported from NuvioMobile EmbeddedSubtitleTimelineLoader + Mp4SubtitleSampleTables.
// Reads only container metadata via HTTP Range requests; no video download, no ffmpeg.
// Returns timing-only reference cues (text is empty) with estimated durations.

const INITIAL_PROBE = 512 * 1024;
const TAIL_PROBE = 4 * 1024 * 1024;
const MAX_CUES_BYTES = 8 * 1024 * 1024;
const MAX_MOOV_BYTES = 24 * 1024 * 1024;
const MAX_RANGE_REQUESTS = 16;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const DEFAULT_RANGE_TIMEOUT = 6000;
const DEFAULT_CUE_DURATION = 5000;
const LAST_CUE_DURATION = 2000;
const MAX_INTER_CUE_DURATION = 4000;
const MAX_REFERENCE_CUES = 6000;

const ID = {
  EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB,
  SeekID: 0x53AB, SeekPosition: 0x53AC, Info: 0x1549A966, TimestampScale: 0x2AD7B1,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackType: 0x83,
  CodecID: 0x86, FlagDefault: 0x88, FlagForced: 0x55AA, FlagSDH: 0x55AB,
  Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7,
  CueTrack: 0xF7, CueDuration: 0xB2,
};

function readVint(buf, pos, keepMarker = false) {
  if (pos < 0 || pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;
  let len = 1;
  while (len < 8 && !(first & (0x80 >>> (len - 1)))) len++;
  if (pos + len > buf.length) return null;
  let value = keepMarker ? first : first & ~(0x80 >>> (len - 1));
  for (let i = 1; i < len; i++) value = value * 256 + buf[pos + i];
  const allOnes = keepMarker ? value === Math.pow(2, 7 * len) - 1 :
    value === Math.pow(2, 7 * len) - 1;
  return { value, length: len, unknown: !keepMarker && allOnes };
}

function readUint(buf, pos, size) {
  if (pos < 0 || pos + size > buf.length) return null;
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[pos + i];
  return v;
}

function readString(buf, pos, size) {
  if (pos < 0 || pos + size > buf.length) return '';
  return buf.toString('utf8', pos, pos + size).replace(/\0+$/, '');
}

function iterateElements(buf, start, end, fn) {
  let pos = start;
  while (pos + 2 <= end) {
    const id = readVint(buf, pos, true);
    if (!id) break;
    const size = readVint(buf, pos + id.length, false);
    if (!size) break;
    const data = pos + id.length + size.length;
    const dataEnd = size.unknown ? end : Math.min(end, data + size.value);
    if (dataEnd < data || data > end) break;
    if (fn(id.value, data, dataEnd, pos) === false) return false;
    if (size.unknown) return true;
    pos = dataEnd;
  }
  return true;
}

class RangeReader {
  constructor(url, headers = {}, options = {}) {
    this.url = url;
    this.headers = { ...headers };
    delete this.headers['Range'];
    delete this.headers['Accept-Encoding'];
    delete this.headers['Content-Length'];
    this.requests = 0;
    this.bytes = 0;
    this.timeout = options.timeout || DEFAULT_RANGE_TIMEOUT;
    this.deadline = Date.now() + (options.totalTimeout || 12000);
    this.cache = [];
  }
  async get(start, length) {
    if (this.requests >= MAX_RANGE_REQUESTS || this.bytes >= MAX_TOTAL_BYTES) throw new Error('range budget');
    if (Date.now() > this.deadline) throw new Error('range timeout');
    for (const c of this.cache) {
      if (start >= c.start && start + length <= c.start + c.buf.length) {
        return c.buf.subarray(start - c.start, start - c.start + length);
      }
    }
    const end = start + length - 1;
    const signal = AbortSignal.timeout(Math.min(this.timeout, Math.max(500, this.deadline - Date.now())));
    const res = await fetch(this.url, {
      headers: { ...this.headers, Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
      signal, redirect: 'follow',
    });
    this.requests++;
    if (res.status !== 206 && start > 0) throw new Error(`range status ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    this.bytes += buf.length;
    if (buf.length) this.cache.push({ start, buf });
    return buf;
  }
}

function findSegment(buf) {
  let found = null;
  iterateElements(buf, 0, buf.length, (id, data, end, pos) => {
    if (id === ID.Segment) { found = { data, end, pos }; return false; }
  });
  return found;
}

function findElement(buf, wantedId, start = 0, end = buf.length) {
  let found = null;
  iterateElements(buf, start, end, (id, data, dend) => {
    if (id === wantedId) { found = { data, end: dend }; return false; }
  });
  return found;
}

function parseSeekHeads(buf, segmentStart, segmentEnd) {
  const seeks = [];
  iterateElements(buf, segmentStart, segmentEnd, (id, data, end) => {
    if (id !== ID.SeekHead) return;
    iterateElements(buf, data, end, (sid, sdata, send) => {
      if (sid !== ID.Seek) return;
      let seekID = null, position = null;
      iterateElements(buf, sdata, send, (iid, idata, iend) => {
        if (iid === ID.SeekID) seekID = readUint(buf, idata, iend - idata);
        else if (iid === ID.SeekPosition) position = readUint(buf, idata, iend - idata);
      });
      if (seekID != null && position != null) seeks.push({ id: seekID, position: segmentStart + position });
    });
  });
  return seeks;
}

function parseInfo(buf, infoStart, infoEnd) {
  let scale = 1000000;
  iterateElements(buf, infoStart, infoEnd, (id, data, end) => {
    if (id === ID.TimestampScale) {
      const v = readUint(buf, data, end - data);
      if (v) scale = v;
    }
  });
  return scale;
}

function parseTracks(buf, start, end) {
  const tracks = [];
  iterateElements(buf, start, end, (id, data, dend) => {
    if (id !== ID.TrackEntry) return;
    let number = null, type = null, codec = '', forced = false;
    iterateElements(buf, data, dend, (iid, idata, iend) => {
      const v = readUint(buf, idata, iend - idata);
      if (iid === ID.TrackNumber) number = v;
      else if (iid === ID.TrackType) type = v;
      else if (iid === ID.CodecID) codec = readString(buf, idata, iend - idata);
      else if (iid === ID.FlagForced) forced = v === 1;
    });
    if (type === 17 && number != null) tracks.push({ number, codec, forced });
  });
  return tracks;
}

function parseCues(buf, start, end, trackFilter) {
  const byTrack = new Map();
  iterateElements(buf, start, end, (id, data, dend) => {
    if (id !== ID.CuePoint) return;
    let time = null;
    const positions = [];
    iterateElements(buf, data, dend, (iid, idata, iend) => {
      if (iid === ID.CueTime) time = readUint(buf, idata, iend - idata);
      else if (iid === ID.CueTrackPositions) {
        let track = null, duration = null;
        iterateElements(buf, idata, iend, (cid, cdata, cend) => {
          if (cid === ID.CueTrack) track = readUint(buf, cdata, cend - cdata);
          else if (cid === ID.CueDuration) duration = readUint(buf, cdata, cend - cdata);
        });
        if (track != null) positions.push({ track, duration });
      }
    });
    if (time == null || !positions.length) return;
    for (const p of positions) {
      if (!trackFilter.has(p.track)) continue;
      if (!byTrack.has(p.track)) byTrack.set(p.track, []);
      byTrack.get(p.track).push({ time, duration: p.duration });
    }
  });
  return byTrack;
}

function makeCues(points, scale) {
  const sorted = points.slice().sort((a, b) => a.time - b.time);
  const startMs = sorted.map((p) => Math.max(0, Math.round((p.time * scale) / 1e6)));
  return startMs.map((start, i) => {
    let end;
    if (i + 1 < startMs.length) {
      end = start + Math.min(MAX_INTER_CUE_DURATION, Math.max(1, startMs[i + 1] - start));
    } else if (startMs.length === 1) {
      end = start + DEFAULT_CUE_DURATION;
    } else {
      end = start + LAST_CUE_DURATION;
    }
    return { start, end, text: '' };
  }).filter((c) => c.end > c.start).slice(0, MAX_REFERENCE_CUES);
}

async function loadMatroska(url, reader, options) {
  const head = await reader.get(0, INITIAL_PROBE);
  const seg = findSegment(head);
  if (!seg) return null;
  const seeks = parseSeekHeads(head, seg.data, seg.end);
  let scale = 1000000, tracks = [];
  let info = seeks.find((s) => s.id === ID.Info);
  let trackSeek = seeks.find((s) => s.id === ID.Tracks);
  if (info) {
    try {
      const b = await reader.get(info.position, 65536);
      const el = findElement(b, ID.Info);
      if (el) scale = parseInfo(b, el.data, el.end);
    } catch { /* ignore */ }
  } else {
    iterateElements(head, seg.data, seg.end, (id, data, end) => {
      if (id === ID.Info) scale = parseInfo(head, data, end);
    });
  }
  if (trackSeek) {
    try {
      const b = await reader.get(trackSeek.position, 512 * 1024);
      const el = findElement(b, ID.Tracks);
      if (el) tracks = parseTracks(b, el.data, el.end);
    } catch { /* ignore */ }
  } else {
    iterateElements(head, seg.data, seg.end, (id, data, end) => {
      if (id === ID.Tracks) tracks = parseTracks(head, data, end);
    });
  }
  if (!tracks.length) return null;
  const filter = new Set(tracks.map((t) => t.number));
  let cuesBuf = null, cuesStart = 0, cuesEnd = 0;
  const inline = (() => {
    let found = null;
    iterateElements(head, seg.data, seg.end, (id, data, end) => {
      if (id === ID.Cues) { found = { buf: head, start: data, end }; return false; }
    });
    return found;
  })();
  if (inline) {
    cuesBuf = inline.buf; cuesStart = inline.start; cuesEnd = inline.end;
  } else {
    const cueSeek = seeks.find((s) => s.id === ID.Cues);
    if (cueSeek) {
      cuesBuf = await reader.get(cueSeek.position, MAX_CUES_BYTES);
      const el = findElement(cuesBuf, ID.Cues);
      if (el) { cuesStart = el.data; cuesEnd = el.end; }
    } else {
      const tail = await reader.get(Math.max(0, (options.size || 0) - TAIL_PROBE), TAIL_PROBE);
      const marker = Buffer.from([0x1C, 0x53, 0xBB, 0x6B]);
      const idx = tail.indexOf(marker);
      if (idx < 0) return null;
      const sz = readVint(tail, idx + 4, false);
      cuesBuf = tail; cuesStart = idx + 4 + (sz ? sz.length : 0); cuesEnd = tail.length;
    }
  }
  const byTrack = parseCues(cuesBuf, cuesStart, cuesEnd, filter);
  const result = [];
  for (const track of tracks) {
    const points = byTrack.get(track.number);
    if (!points || points.length < 4) continue;
    const cues = makeCues(points, scale);
    if (cues.length < 4) continue;
    const span = cues[cues.length - 1].start - cues[0].start;
    if (span < 10000) continue;
    result.push({ key: `mkv:${track.number}`, cues, forced: track.forced,
      codec: track.codec, spanMs: span });
  }
  return result.sort((a, b) => b.cues.length - a.cues.length);
}

function findBox(buf, type, start = 0, end = buf.length) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = readUint(buf, pos, 4);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    let header = 8;
    if (size === 1) {
      size = readUint(buf, pos + 8, 8);
      header = 16;
    } else if (size === 0) size = end - pos;
    if (!size || size < header || pos + size > end) break;
    if (name === type) return { start: pos, size, data: pos + header, end: pos + size };
    pos += size;
  }
  return null;
}

function parseStts(buf, start, end, timescale) {
  const times = [];
  const version = buf[start];
  const count = readUint(buf, start + 4, 4);
  let pos = start + 8;
  let t = 0;
  for (let i = 0; i < count && pos + 8 <= end; i++) {
    const sampleCount = readUint(buf, pos, 4);
    const delta = readUint(buf, pos + 4, 4);
    pos += 8;
    for (let j = 0; j < sampleCount && times.length < MAX_REFERENCE_CUES; j++) {
      times.push(Math.round((t * 1000) / timescale));
      t += delta;
    }
  }
  return { times, version };
}

function parseMoov(buf) {
  const tracks = [];
  let pos = 0;
  while (pos + 8 <= buf.length) {
    let size = readUint(buf, pos, 4);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    let header = 8;
    if (size === 1) { size = readUint(buf, pos + 8, 8); header = 16; }
    if (!size || size < header || pos + size > buf.length) break;
    if (name !== 'trak') { pos += size; continue; }
    const trak = buf.subarray(pos, pos + size);
    const mdia = findBox(trak, 'mdia');
    const hdlr = mdia && findBox(trak, 'hdlr', mdia.data, mdia.end);
    if (hdlr) {
      const handler = trak.toString('ascii', hdlr.data + 8, hdlr.data + 12);
      if (handler === 'sbtl' || handler === 'text') {
        const mdhd = findBox(trak, 'mdhd', mdia.data, mdia.end);
        let timescale = 1000;
        if (mdhd) {
          const ver = trak[mdhd.data];
          timescale = ver === 1 ? readUint(trak, mdhd.data + 20, 4) : readUint(trak, mdhd.data + 12, 4);
        }
        const minf = findBox(trak, 'minf', mdia.data, mdia.end);
        const stbl = minf && findBox(trak, 'stbl', minf.data, minf.end);
        const stts = stbl && findBox(trak, 'stts', stbl.data, stbl.end);
        if (stts) {
          const { times } = parseStts(trak, stts.data, stts.end, timescale || 1000);
          if (times.length >= 4) {
            const cues = times.map((start, i) => ({ start,
              end: start + (i + 1 < times.length ? Math.min(4000, Math.max(1, times[i + 1] - start)) : 2000),
              text: '' }));
            if (cues[cues.length - 1].start - cues[0].start >= 10000) {
              tracks.push({ key: `mp4:${tracks.length}`, cues, forced: false, codec: handler });
            }
          }
        }
      }
    }
    pos += size;
  }
  return tracks;
}

async function loadMp4(url, reader, options) {
  const head = await reader.get(0, Math.min(INITIAL_PROBE, 262144));
  let moov = findBox(head, 'moov');
  if (!moov) {
    const tail = await reader.get(Math.max(0, (options.size || 0) - TAIL_PROBE), TAIL_PROBE);
    moov = findBox(tail, 'moov');
    if (moov) return parseMoov(tail.subarray(moov.start, moov.end));
    return null;
  }
  const buf = await reader.get(moov.start, Math.min(moov.size, MAX_MOOV_BYTES));
  return parseMoov(buf);
}

export async function extractEmbeddedTracks(url, headers = {}, options = {}) {
  if (!/^https?:\/\//i.test(url)) return [];
  const reader = new RangeReader(url, headers, options);
  let tracks = [];
  try {
    tracks = await loadMatroska(url, reader, options) || [];
    if (!tracks.length) tracks = await loadMp4(url, reader, options) || [];
  } catch {
    return [];
  }
  return tracks.filter((t) => t.cues.length >= 4 && t.spanMs >= 10000);
}

export function bestReference(tracks) {
  if (!tracks || !tracks.length) return null;
  return tracks.reduce((a, b) => (!a || b.cues.length > a.cues.length ? b : a), null);
}

export { DEFAULT_CUE_DURATION };
export { RangeReader, readVint, readUint, iterateElements, findSegment, findElement, parseSeekHeads, parseTracks, parseCues, parseInfo, loadMatroska };
