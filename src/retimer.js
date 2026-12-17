// Ported from NuvioMobile AutoSyncTimelineRetime (commonMain):
// composeApp/src/commonMain/kotlin/com/nuvio/app/features/autosync/AutoSyncTimelineRetime.kt
// Text-independent whole-timeline alignment: bitset activity cross-correlation over
// candidate frame-rate scales + offsets, delay-only fast path, affine transform,
// conservative local per-cue anchoring.

const COARSE_BIN = 500;
const FINE_BIN = 100;
const MAX_OFFSET = 180000;
const WIDE_MAX_OFFSET = 900000;
const MAX_CUE_DURATION = 20000;
const MAX_TIMELINE = 8 * 3600 * 1000;
const MIN_SCALE = 0.94;
const MAX_SCALE = 1.06;
const TIE_EPS = 0.002;
const TIE_SPREAD = 3000;
const FINE_RADIUS = 750;
const START_TOL = 200;
const DISTINCT_TRANSFORM = 3000;
const MARGIN_DISTINCT_MS = 60000;
const MIN_SCORE = 0.55;
const MIN_MARGIN = 0.02;
const SMALL_LIMIT = 8;
const DELAY_MIN_SCORE = 0.78;
const DELAY_MIN_MARGIN = 0.02;
const DELAY_SEG_MIN_SCORE = 0.68;
const DELAY_SEG_RADIUS = 1000;
const DELAY_SEG_MAX_DELTA = 500;

function popcount32(v) {
  v >>>= 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function wordAt(arr, i) {
  return i >= 0 && i < arr.length ? arr[i] >>> 0 : 0;
}

function packedWindow(arr, startBit) {
  const wi = Math.floor(startBit / 32);
  const bo = ((startBit % 32) + 32) % 32;
  const low = wordAt(arr, wi);
  if (bo === 0) return low;
  const high = wordAt(arr, wi + 1);
  return ((low >>> bo) | (high << (32 - bo))) >>> 0;
}

function rangeMask(firstBit, lastBit) {
  const lower = firstBit === 0 ? 0xffffffff : ((0xffffffff << firstBit) >>> 0);
  const upper = lastBit === 31 ? 0xffffffff : (((1 << (lastBit + 1)) - 1) >>> 0);
  return (lower & upper) >>> 0;
}

class ActivityTimeline {
  constructor(binCount, packed, prefix, activeCount, firstActive, lastActive) {
    this.binCount = binCount;
    this.packed = packed;
    this.prefix = prefix;
    this.activeCount = activeCount;
    this.firstActive = firstActive;
    this.lastActive = lastActive;
    this.lastIndex = binCount - 1;
  }
  word(i) { return wordAt(this.packed, i); }
  prefixCount(exclusiveBin) {
    let b = exclusiveBin;
    if (b <= 0) return 0;
    if (b >= this.binCount) b = this.binCount;
    const wi = b >>> 5;
    const bit = b & 31;
    let n = this.prefix[wi] | 0;
    if (bit) n += popcount32(this.word(wi) & ((1 << bit) - 1));
    return n;
  }
}

function buildActivityTimeline(cues, scale, binMs) {
  if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) return null;
  if (!cues.length || binMs <= 0) return null;
  const unit = scale === 1;
  let maxEnd = 0;
  const spans = [];
  for (const cue of cues) {
    const safeStart = Math.max(0, cue.start);
    let safeEnd = Math.max(safeStart + 1, cue.end);
    safeEnd = Math.min(safeEnd, safeStart + MAX_CUE_DURATION);
    let s, e;
    if (unit) {
      s = safeStart; e = safeEnd;
    } else {
      s = Math.max(0, Math.round(safeStart * scale));
      e = Math.max(s + 1, Math.round(safeEnd * scale));
    }
    if (e > MAX_TIMELINE) return null;
    if (e > maxEnd) maxEnd = e;
    spans.push([s, e]);
  }
  const binCount = Math.max(1, Math.floor((maxEnd + binMs) / binMs));
  const words = Math.ceil(binCount / 32);
  const packed = new Uint32Array(words);
  const lastBin = binCount - 1;
  for (const [s, e] of spans) {
    const first = Math.min(lastBin, Math.max(0, Math.floor(s / binMs)));
    const lastExclusive = Math.min(binCount, Math.max(first + 1, Math.ceil(e / binMs)));
    for (let b = first; b < lastExclusive; b++) packed[b >>> 5] |= (1 << (b & 31));
  }
  const prefix = new Int32Array(words + 1);
  let activeCount = 0, firstActive = -1, lastActive = -1;
  for (let w = 0; w < words; w++) {
    const v = packed[w] >>> 0;
    if (v) {
      if (firstActive < 0) firstActive = (w << 5) + (31 - Math.clz32(v & -v));
      lastActive = (w << 5) + (31 - Math.clz32(v));
      activeCount += popcount32(v);
    }
    prefix[w + 1] = prefix[w] + popcount32(v);
  }
  if (!activeCount) return null;
  return new ActivityTimeline(binCount, packed, prefix, activeCount, firstActive, lastActive);
}

function countShifted(ref, tgt, offsetBins, sourceStart, sourceEnd) {
  const cs = Math.max(sourceStart, tgt.firstActive, ref.firstActive - offsetBins);
  const ce = Math.min(sourceEnd, tgt.lastActive, ref.lastActive - offsetBins);
  if (ce < cs) return 0;
  const fw = cs >>> 5, lw = ce >>> 5;
  const ws = Math.floor(offsetBins / 32);
  const bo = ((offsetBins % 32) + 32) % 32;
  let inter = 0;
  if (fw === lw) {
    const aligned = packedWindow(ref.packed, (fw << 5) + offsetBins);
    inter = popcount32((tgt.word(fw) & aligned & rangeMask(cs & 31, ce & 31)) >>> 0);
  } else if (bo === 0) {
    inter += popcount32((tgt.word(fw) & ref.word(fw + ws) & rangeMask(cs & 31, 31)) >>> 0);
    for (let w = fw + 1; w < lw; w++) inter += popcount32((tgt.word(w) & ref.word(w + ws)) >>> 0);
    inter += popcount32((tgt.word(lw) & ref.word(lw + ws) & rangeMask(0, ce & 31)) >>> 0);
  } else {
    const inv = 32 - bo;
    inter += popcount32((tgt.word(fw) & packedWindow(ref.packed, (fw << 5) + offsetBins) & rangeMask(cs & 31, 31)) >>> 0);
    for (let w = fw + 1; w < lw; w++) {
      const a = ((ref.word(w + ws) >>> bo) | (ref.word(w + ws + 1) << inv)) >>> 0;
      inter += popcount32((tgt.word(w) & a) >>> 0);
    }
    inter += popcount32((tgt.word(lw) & packedWindow(ref.packed, (lw << 5) + offsetBins) & rangeMask(0, ce & 31)) >>> 0);
  }
  return inter;
}

function scoreActivityOffset(ref, tgt, offsetBins) {
  const sourceStart = Math.max(0, -offsetBins);
  const sourceEnd = Math.min(tgt.lastIndex, ref.lastIndex - offsetBins);
  if (sourceEnd < sourceStart) return null;
  const full = sourceStart <= tgt.firstActive && sourceEnd >= tgt.lastActive;
  const visible = full ? tgt.activeCount : tgt.prefixCount(sourceEnd + 1) - tgt.prefixCount(sourceStart);
  if (visible <= 0) return null;
  const inter = countShifted(ref, tgt, offsetBins, sourceStart, sourceEnd);
  const rwStart = Math.max(0, tgt.firstActive + offsetBins);
  const rwEnd = Math.min(ref.lastIndex, tgt.lastActive + offsetBins);
  if (rwEnd < rwStart) return null;
  const refIn = ref.prefixCount(rwEnd + 1) - ref.prefixCount(rwStart);
  if (refIn <= 0) return null;
  const precision = inter / visible;
  const recall = inter / refIn;
  let score = 0.72 * precision + 0.28 * recall;
  if (!full) score *= 0.85 + 0.15 * Math.min(1, Math.max(0, visible / tgt.activeCount));
  return score;
}

function scoreActivityOffsetSegment(ref, tgt, offsetBins, segment, coverageOnly = false) {
  if (segment < 0 || segment > 2) return null;
  const span = tgt.lastActive - tgt.firstActive + 1;
  if (span <= 0) return null;
  const ss = tgt.firstActive + Math.floor((span * segment) / 3);
  const se = segment === 2 ? tgt.lastActive : tgt.firstActive + Math.floor((span * (segment + 1)) / 3) - 1;
  if (se < ss) return null;
  const visible = tgt.prefixCount(se + 1) - tgt.prefixCount(ss);
  if (visible <= 0) return null;
  const inter = countShifted(ref, tgt, offsetBins, ss, se);
  const precision = inter / visible;
  if (coverageOnly) return precision;
  const rwStart = Math.max(0, ss + offsetBins);
  const rwEnd = Math.min(ref.lastIndex, se + offsetBins);
  if (rwEnd < rwStart) return null;
  const refIn = ref.prefixCount(rwEnd + 1) - ref.prefixCount(rwStart);
  if (refIn <= 0) return null;
  return 0.72 * precision + 0.28 * (inter / refIn);
}

function coarseOffsetRange(ref, tgt, maxOffsetMs = MAX_OFFSET) {
  const base = Math.floor(maxOffsetMs / COARSE_BIN);
  const refSpan = ref.lastActive - ref.firstActive;
  const tgtSpan = tgt.lastActive - tgt.firstActive;
  if (tgtSpan >= refSpan * 0.75) return [-base, base];
  return [Math.min(-base, ref.firstActive - tgt.firstActive - base),
    Math.max(base, ref.lastActive - tgt.lastActive + base)];
}

function activityScaleCandidates(refCues, tgtCues) {
  const base = [1.0, 25 / 23.976, 23.976 / 25, 25 / 24, 24 / 25, 24 / 23.976, 23.976 / 24];
  const refSpan = refCues[refCues.length - 1].start - refCues[0].start;
  const tgtSpan = tgtCues[tgtCues.length - 1].start - tgtCues[0].start;
  if (refSpan > 0 && tgtSpan > 0) {
    const ratio = refSpan / tgtSpan;
    if (ratio >= MIN_SCALE && ratio <= MAX_SCALE) base.push(ratio);
  }
  if (refCues.length >= 20 && tgtCues.length >= 20) {
    const r1 = refCues[Math.floor(refCues.length * 9 / 10)].start - refCues[Math.floor(refCues.length / 10)].start;
    const t1 = tgtCues[Math.floor(tgtCues.length * 9 / 10)].start - tgtCues[Math.floor(tgtCues.length / 10)].start;
    if (r1 > 0 && t1 > 0) {
      const ratio = r1 / t1;
      if (ratio >= MIN_SCALE && ratio <= MAX_SCALE && !base.some((s) => Math.abs(s - ratio) < 0.0012)) base.push(ratio);
    }
  }
  const unique = [];
  base.filter((s) => Number.isFinite(s) && s >= MIN_SCALE && s <= MAX_SCALE)
    .sort((a, b) => a - b)
    .forEach((s) => { if (!unique.some((u) => Math.abs(u - s) < 0.00035)) unique.push(s); });
  return unique;
}

function startAgreement(refStarts, tgtStarts, scale, interceptMs) {
  if (!refStarts.length || !tgtStarts.length) return 0;
  const inv = 1 / (START_TOL + 1);
  let low = 0, agreement = 0;
  for (const t of tgtStarts) {
    const mapped = Math.round(t * scale) + interceptMs;
    while (low < refStarts.length && refStarts[low] < mapped) low++;
    let nearest = Infinity;
    if (low < refStarts.length) nearest = refStarts[low] - mapped;
    if (low > 0) nearest = Math.min(nearest, mapped - refStarts[low - 1]);
    if (nearest <= START_TOL) agreement += 1 - nearest * inv;
  }
  return agreement / tgtStarts.length;
}

function findTieRange(scores, firstOffset, bestIndex) {
  const best = scores[bestIndex];
  const threshold = best - TIE_EPS;
  const maxSpread = Math.floor(TIE_SPREAD / COARSE_BIN);
  let s = bestIndex, e = bestIndex;
  while (s > 0 && bestIndex - (s - 1) <= maxSpread && scores[s - 1] >= threshold) s--;
  while (e < scores.length - 1 && (e + 1) - bestIndex <= maxSpread && scores[e + 1] >= threshold) e++;
  return [(firstOffset + s) * COARSE_BIN, (firstOffset + e) * COARSE_BIN];
}

function fineSearch(refFine, tgtFine, scale, coarseIntercept, tieStart, tieEnd, refStarts, tgtStarts) {
  const from = Math.max(tieStart - FINE_RADIUS, coarseIntercept - TIE_SPREAD);
  const to = Math.min(tieEnd + FINE_RADIUS, coarseIntercept + TIE_SPREAD);
  const scored = [];
  for (let ms = from; ms <= to; ms += FINE_BIN) {
    const bins = Math.round(ms / FINE_BIN);
    const score = scoreActivityOffset(refFine, tgtFine, bins);
    if (score != null) scored.push({ scale, intercept: bins * FINE_BIN, score });
  }
  if (!scored.length) return null;
  let best = scored[0];
  for (const c of scored) if (c.score > best.score) best = c;
  const tied = scored.filter((c) => c.score >= best.score - TIE_EPS);
  if (tied.length < 2) return best;
  let chosen = best, chosenAgreement = startAgreement(refStarts, tgtStarts, scale, best.intercept);
  for (const c of tied) {
    if (c === best) continue;
    const a = startAgreement(refStarts, tgtStarts, scale, c.intercept);
    if (a > chosenAgreement) { chosen = c; chosenAgreement = a; }
  }
  return chosen;
}

function coarseScores(refCoarse, tgtCoarse, firstOffset, count) {
  const scores = new Float64Array(count).fill(NaN);
  let bestIndex = -1, bestScore = -Infinity;
  for (let i = 0; i < count; i++) {
    const score = scoreActivityOffset(refCoarse, tgtCoarse, firstOffset + i);
    if (score == null) continue;
    scores[i] = score;
    if (score > bestScore) { bestScore = score; bestIndex = i; }
  }
  return { scores, bestIndex, bestScore };
}

function discoverAlignment(refCues, tgtCues, refUnit, tgtUnit, maxOffset = MAX_OFFSET) {
  if (refCues.length < 4 || tgtCues.length < 4) return null;
  const scales = activityScaleCandidates(refCues, tgtCues);
  const refCoarse = refUnit.coarse;
  const perScale = [];
  let best = null;
  let unitBest = null;
  for (const scale of scales) {
    const tgtCoarse = scale === 1 ? tgtUnit.coarse : buildActivityTimeline(tgtCues, scale, COARSE_BIN);
    if (!tgtCoarse) { perScale.push(null); continue; }
    const [first, last] = coarseOffsetRange(refCoarse, tgtCoarse, maxOffset);
    const count = last - first + 1;
    const result = coarseScores(refCoarse, tgtCoarse, first, count);
    const entry = { scores: result.scores, firstOffset: first, targetEnd: Math.max(...tgtCues.map((c) => c.end)) };
    perScale.push(entry);
    if (result.bestIndex < 0) continue;
    const intercept = (first + result.bestIndex) * COARSE_BIN;
    const cand = { scale, intercept, score: result.bestScore, offsetIndex: result.bestIndex };
    if (!best || cand.score > best.score) best = cand;
    if (scale === 1 && (!unitBest || cand.score > unitBest.score)) unitBest = cand;
  }
  if (!best) return null;
  const targetEnd = Math.max(...tgtCues.map((c) => c.end));
  const bestEndPos = targetEnd * best.scale + best.intercept;
  // second-best distinct transform across all scales (for margin)
  let second = 0, hasSecond = false;
  for (let si = 0; si < scales.length; si++) {
    const entry = perScale[si];
    if (!entry) continue;
    for (let i = 0; i < entry.scores.length; i++) {
      const score = entry.scores[i];
      if (!Number.isFinite(score)) continue;
      if (si === scales.indexOf(best.scale) && i === best.offsetIndex) continue;
      const intercept = (entry.firstOffset + i) * COARSE_BIN;
      const diff = Math.max(Math.abs(best.intercept - intercept), Math.abs(bestEndPos - (targetEnd * scales[si] + intercept)));
      if (diff >= MARGIN_DISTINCT_MS && (!hasSecond || score > second)) { second = score; hasSecond = true; }
    }
  }
  const margin = best.score - (hasSecond ? second : 0);
  const refFine = refUnit.fine;
  const tgtFine = best.scale === 1 ? tgtUnit.fine : buildActivityTimeline(tgtCues, best.scale, FINE_BIN);
  if (!tgtFine) return { ...best, margin, seed: null };
  const entry = perScale[scales.indexOf(best.scale)];
  const [tieStart, tieEnd] = findTieRange(entry.scores, entry.firstOffset, best.offsetIndex);
  const refStarts = refCues.map((c) => Math.max(0, c.start));
  const tgtStarts = tgtCues.map((c) => Math.max(0, c.start));
  const fine = fineSearch(refFine, tgtFine, best.scale, best.intercept, tieStart, tieEnd, refStarts, tgtStarts) || best;
  const seed = unitBest ? {
    scores: perScale[scales.indexOf(unitBest.scale)]?.scores,
    firstOffset: perScale[scales.indexOf(unitBest.scale)]?.firstOffset,
    bestIndex: unitBest.offsetIndex,
    bestScore: unitBest.score,
    scale: unitBest.scale,
  } : null;
  return { scale: fine.scale, intercept: fine.intercept, score: fine.score, margin, seed };
}

function delayEvidence(refUnit, tgtUnit, seed) {
  if (seed && seed.scores) {
    const scores = seed.scores;
    let bestIndex = seed.bestIndex, bestScore = seed.bestScore;
    if (bestIndex < 0) return null;
    const first = seed.firstOffset;
    return { scores, firstOffset: first, bestIndex, bestScore };
  }
  const refCoarse = refUnit.coarse, tgtCoarse = tgtUnit.coarse;
  const [first, last] = coarseOffsetRange(refCoarse, tgtCoarse);
  return coarseScores(refCoarse, tgtCoarse, first, last - first + 1);
}

function findDelayOnly(refUnit, tgtUnit, targetSize, evidence, strict = true) {
  if (targetSize < 4 || !evidence || evidence.bestIndex < 0) return null;
  const first = evidence.firstOffset;
  const scores = evidence.scores;
  const bestIndex = evidence.bestIndex;
  const bestCoarse = { intercept: (first + bestIndex) * COARSE_BIN, score: evidence.bestScore };
  const distinctBins = Math.ceil(MARGIN_DISTINCT_MS / COARSE_BIN);
  let second = 0, hasSecond = false;
  for (let i = 0; i < scores.length; i++) {
    if (Math.abs(i - bestIndex) < distinctBins) continue;
    const score = scores[i];
    if (Number.isFinite(score) && (!hasSecond || score > second)) { second = score; hasSecond = true; }
  }
  const margin = bestCoarse.score - (hasSecond ? second : 0);
  const minMargin = strict ? DELAY_MIN_MARGIN : 0.01;
  let accepted = margin >= minMargin;
  let stableOverride = !accepted && margin >= 0.01;
  if (!accepted && !stableOverride) return null;

  const [tieStart, tieEnd] = findTieRange(scores, first, bestIndex);
  const refStarts = [], tgtStarts = [];
  const fine = fineSearch(refUnit.fine, tgtUnit.fine, 1.0, bestCoarse.intercept, tieStart, tieEnd,
    refUnit.starts, tgtUnit.starts) || { intercept: bestCoarse.intercept, score: bestCoarse.score };
  if (fine.score < DELAY_MIN_SCORE) return null;
  if (!strict) return { offset: fine.intercept, score: fine.score, margin, segmentsPassed: 3, stableOverride };

  const globalBins = Math.round(fine.intercept / FINE_BIN);
  const radius = Math.round(DELAY_SEG_RADIUS / FINE_BIN);
  const maxDelta = Math.round(DELAY_SEG_MAX_DELTA / FINE_BIN);
  let available = 0, passed = 0;
  for (let seg = 0; seg < 3; seg++) {
    let segBest = -Infinity;
    const segScores = new Float64Array(2 * radius + 1).fill(NaN);
    for (let d = -radius; d <= radius; d++) {
      const score = scoreActivityOffsetSegment(refUnit.fine, tgtUnit.fine, globalBins + d, seg);
      if (score == null) continue;
      segScores[d + radius] = score;
      if (score > segBest) segBest = score;
    }
    if (segBest === -Infinity) continue;
    let segBin = globalBins, closest = Infinity;
    for (let d = -radius; d <= radius; d++) {
      const score = segScores[d + radius];
      if (!Number.isFinite(score) || score < segBest - TIE_EPS) continue;
      if (Math.abs(d) < closest) { closest = Math.abs(d); segBin = globalBins + d; }
    }
    available++;
    if (segBest >= DELAY_SEG_MIN_SCORE && Math.abs(segBin - globalBins) <= maxDelta) passed++;
  }
  const required = targetSize < SMALL_LIMIT ? 2 : 3;
  if (available < required || passed < required) return null;
  return { offset: fine.intercept, score: fine.score, margin, segmentsPassed: passed, stableOverride };
}

function prepareUnit(cues) {
  if (cues.length < 4) return null;
  const coarse = buildActivityTimeline(cues, 1.0, COARSE_BIN);
  const fine = buildActivityTimeline(cues, 1.0, FINE_BIN);
  if (!coarse || !fine) return null;
  const starts = cues.map((c) => Math.max(0, c.start)).sort((a, b) => a - b);
  const scaledCache = new Map();
  return {
    coarse, fine, starts, cues,
    scaledCoarse(scale) {
      if (scale === 1) return coarse;
      if (!scaledCache.has(scale)) scaledCache.set(scale, buildActivityTimeline(cues, scale, COARSE_BIN));
      return scaledCache.get(scale);
    },
  };
}

function median(values) {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function nearestRefStart(refStarts, timeMs, maxDist) {
  let lo = 0, hi = refStarts.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (refStarts[mid] < timeMs) lo = mid + 1; else hi = mid; }
  let best = Infinity, idx = -1;
  if (lo < refStarts.length) { best = refStarts[lo] - timeMs; idx = lo; }
  if (lo > 0) {
    const d = timeMs - refStarts[lo - 1];
    if (d < best) { best = d; idx = lo - 1; }
  }
  return idx >= 0 && best <= maxDist ? { index: idx, distance: best } : null;
}

function refineTransform(reference, target, scale, intercept) {
  const refStarts = reference.map((c) => c.start);
  const residuals = [];
  for (const cue of target) {
    const mapped = Math.round(cue.start * scale + intercept);
    const near = nearestRefStart(refStarts, mapped, 1250);
    if (near) residuals.push(refStarts[near.index] - mapped);
  }
  if (residuals.length < 8) return intercept;
  const med = median(residuals);
  if (Math.abs(med) <= 1500) return intercept + med;
  return intercept;
}

export { buildActivityTimeline, scoreActivityOffset, prepareUnit };

export function alignTimelines(reference, target, options = {}) {
  const ref = reference.slice().sort((a, b) => a.start - b.start);
  const tgt = target.slice().sort((a, b) => a.start - b.start);
  if (ref.length < 4 || tgt.length < 4) return null;
  const refUnit = prepareUnit(ref);
  const tgtUnit = prepareUnit(tgt);
  if (!refUnit || !tgtUnit) return null;

  const discovery = discoverAlignment(ref, tgt, refUnit, tgtUnit, options.wide ? WIDE_MAX_OFFSET : MAX_OFFSET);
  const evidence = discovery?.seed || delayEvidence(refUnit, tgtUnit, null);
  const delay = findDelayOnly(refUnit, tgtUnit, tgt.length, evidence);
  const weakDelay = !delay && discovery && Math.abs(discovery.scale - 1) <= 0.0015
    ? findDelayOnly(refUnit, tgtUnit, tgt.length, evidence, false)
    : null;

  let scale = 1, intercept = 0, score = 0, margin = 0, method = 'none';
  if (delay && (!discovery || Math.abs(discovery.scale - 1) <= 0.0015)) {
    scale = 1; intercept = refineTransform(ref, tgt, 1, delay.offset); score = delay.score; margin = delay.margin;
    method = 'delay-only';
  } else if (weakDelay && weakDelay.score >= discovery.score - 0.02) {
    scale = 1; intercept = refineTransform(ref, tgt, 1, weakDelay.offset);
    score = weakDelay.score; margin = weakDelay.margin; method = 'delay-only';
  } else if (discovery) {
    scale = discovery.scale; intercept = refineTransform(ref, tgt, discovery.scale, discovery.intercept);
    score = discovery.score; margin = discovery.margin;
    method = 'activity-correlation';
  } else if (delay) {
    scale = 1; intercept = refineTransform(ref, tgt, 1, delay.offset); score = delay.score; margin = delay.margin;
    method = 'delay-only';
  }
  if (method === 'none' || score < MIN_SCORE || margin < MIN_MARGIN) {
    return { confident: false, scale: 1, intercept: 0, score, margin, method: 'rejected',
      reason: `score=${score.toFixed(3)} margin=${margin.toFixed(3)}` };
  }

  const requiredScore = tgt.length < SMALL_LIMIT ? 0.72 : MIN_SCORE;
  const requiredMargin = tgt.length < SMALL_LIMIT ? 0.03 : MIN_MARGIN;
  if (score < requiredScore || margin < requiredMargin) {
    return { confident: false, scale, intercept, score, margin, method: 'rejected',
      reason: `score=${score.toFixed(3)} margin=${margin.toFixed(3)}` };
  }

  const mapTime = (t) => Math.max(0, Math.round(t * scale + intercept));

  let localShifts = null;
  if (options.localAnchor !== false && method === 'activity-correlation') {
    const shifts = [];
    const refStarts = ref.map((c) => c.start);
    for (const cue of tgt) {
      const mapped = Math.max(0, Math.round(cue.start * scale + intercept));
      let lo = 0, hi = refStarts.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (refStarts[mid] < mapped) lo = mid + 1; else hi = mid; }
      let nearest = Infinity, idx = -1;
      if (lo < refStarts.length) nearest = refStarts[lo] - mapped;
      if (lo < refStarts.length) idx = lo;
      if (lo > 0) {
        const d = mapped - refStarts[lo - 1];
        if (d < nearest) { nearest = d; idx = lo - 1; }
      }
      if (idx >= 0 && nearest <= 1250) shifts.push(refStarts[idx] - mapped);
    }
    if (shifts.length >= Math.max(8, Math.floor(tgt.length * 0.6))) localShifts = shifts;
  }

  let finalMap = mapTime;
  if (localShifts && localShifts.length) {
    const med = median(localShifts);
    const filtered = localShifts.filter((v) => Math.abs(v - med) <= 250);
    if (filtered.length >= Math.max(8, Math.floor(localShifts.length * 0.6))) {
      const anchor = median(filtered);
      intercept += anchor;
      finalMap = (t) => Math.max(0, Math.round(t * scale + intercept));
    }
  }

  const mapped = tgt.map((c) => ({ start: mapTime(c.start), end: Math.max(mapTime(c.start) + 1, mapTime(c.end)) }));
  for (let i = 1; i < mapped.length; i++) {
    if (mapped[i].start < mapped[i - 1].start) mapped[i].start = mapped[i - 1].start;
    if (mapped[i].end <= mapped[i].start) mapped[i].end = mapped[i].start + 1;
  }

  const maxShift = Math.max(
    Math.abs((scale - 1) * tgt[0].start + intercept),
    Math.abs((scale - 1) * tgt[tgt.length - 1].start + intercept),
  );
  return {
    confident: true, scale, intercept, score, margin, method,
    maxShiftMs: maxShift,
    cueCount: tgt.length,
    mapStart: (t) => finalMap(t),
    mapEnd: (t) => Math.max(finalMap(t) + 1, Math.round(t * scale + intercept) + 1),
  };
}
