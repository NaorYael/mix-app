import { magnitudeSpectrum } from './fft';

export interface TempoEstimate {
  /** Beats per minute, assumed constant through the track. */
  bpm: number;
  /** Time in seconds of the first downbeat (the "1" of a bar) of the beat grid. */
  firstBeat: number;
  /** 0..1: how clearly the beat grid stands out. Below ~0.15 the grid is a guess. */
  confidence: number;
}

const WINDOW = 1024;
const HOP = 256;
const MIN_BPM = 60;
const MAX_BPM = 200;
/** Most dance and pop music sits near here; used to break half/double-tempo ties. */
const PREFERRED_BPM = 120;

/** Kick drums and bass live below this; their hits mark where the beat is. */
const LOW_BAND_HZ = 200;

function subtractLocalMean(raw: Float32Array): Float32Array {
  // Remove the slowly changing loudness so only the attacks remain.
  const frames = raw.length;
  const radius = 16;
  const envelope = new Float32Array(frames);
  let sum = 0;
  let count = 0;
  for (let f = 0; f < Math.min(frames, radius); f++) {
    sum += raw[f];
    count++;
  }
  for (let f = 0; f < frames; f++) {
    const add = f + radius;
    if (add < frames) {
      sum += raw[add];
      count++;
    }
    const drop = f - radius - 1;
    if (drop >= 0) {
      sum -= raw[drop];
      count--;
    }
    envelope[f] = Math.max(0, raw[f] - sum / count);
  }
  return envelope;
}

/**
 * Onset strength per frame: positive spectral flux on a log-compressed spectrum,
 * minus its local mean. Peaks mark where new notes and drum hits start.
 * `full` covers the whole spectrum; `low` only the kick and bass range.
 */
export function onsetEnvelopes(
  signal: Float32Array,
  sampleRate: number,
): { full: Float32Array; low: Float32Array } {
  const frames = Math.max(0, Math.floor((signal.length - WINDOW) / HOP) + 1);
  const full = new Float32Array(frames);
  const low = new Float32Array(frames);
  const bins = WINDOW / 2 + 1;
  const lowBins = Math.max(2, Math.round((LOW_BAND_HZ * WINDOW) / sampleRate));
  let previous = new Float64Array(bins);
  let current = new Float64Array(bins);

  for (let f = 0; f < frames; f++) {
    magnitudeSpectrum(signal, f * HOP, WINDOW, current);
    let flux = 0;
    let lowFlux = 0;
    for (let b = 1; b < bins; b++) {
      const value = Math.log1p(100 * current[b]);
      const rise = value - previous[b];
      if (rise > 0 && f > 0) {
        flux += rise;
        if (b <= lowBins) {
          lowFlux += rise;
        }
      }
      current[b] = value;
    }
    full[f] = flux;
    low[f] = lowFlux;
    [previous, current] = [current, previous];
  }

  return { full: subtractLocalMean(full), low: subtractLocalMean(low) };
}

export function onsetEnvelope(
  signal: Float32Array,
  sampleRate = 22050,
): Float32Array {
  return onsetEnvelopes(signal, sampleRate).full;
}

/**
 * Frames are ~12 ms apart, too coarse to line up two kick drums. This moves the
 * grid to the kick attacks themselves: for each beat, where the low end rises
 * halfway to the hit's peak within ±30 ms; the grid moves by the median offset.
 */
export function refineBeatPhase(
  signal: Float32Array,
  sampleRate: number,
  bpm: number,
  firstBeat: number,
): number {
  const step = 16;
  const alpha = 1 - Math.exp((-2 * Math.PI * LOW_BAND_HZ) / sampleRate);
  const smooth = 1 - Math.exp(-step / (0.002 * sampleRate));
  const envelope = new Float32Array(Math.floor(signal.length / step));
  let low = 0;
  let energy = 0;
  for (let i = 0, e = 0; e < envelope.length; e++) {
    let sum = 0;
    for (const end = i + step; i < end; i++) {
      low += alpha * (signal[i] - low);
      sum += low * low;
    }
    energy += smooth * (sum / step - energy);
    envelope[e] = energy;
  }

  const beat = 60 / bpm;
  const reach = Math.round((0.03 * sampleRate) / step);
  const offsets: number[] = [];
  for (let t = firstBeat; t < signal.length / sampleRate; t += beat) {
    const center = Math.round((t * sampleRate) / step);
    const from = Math.max(0, center - reach);
    const to = Math.min(envelope.length - 1, center + reach);
    if (to - from < reach) {
      continue;
    }
    // The attack is where the low end crosses halfway from its quiet level to the hit's peak.
    let peakAt = from;
    for (let e = from; e <= to; e++) {
      if (envelope[e] > envelope[peakAt]) {
        peakAt = e;
      }
    }
    let floor = envelope[peakAt];
    for (let e = from; e <= peakAt; e++) {
      floor = Math.min(floor, envelope[e]);
    }
    if (envelope[peakAt] < floor * 2) {
      continue; // no clear hit on this beat
    }
    const half = floor + 0.5 * (envelope[peakAt] - floor);
    let e = peakAt;
    while (e > from && envelope[e - 1] >= half) {
      e--;
    }
    const before = envelope[e - 1] ?? half;
    const frac =
      envelope[e] > before ? (half - before) / (envelope[e] - before) : 0;
    offsets.push(((e - 1 + frac) * step) / sampleRate - t);
  }
  if (offsets.length < 8) {
    return firstBeat;
  }
  offsets.sort((a, b) => a - b);
  return Math.max(0, firstBeat + offsets[Math.floor(offsets.length / 2)]);
}

function interpolate(values: Float32Array, position: number): number {
  const i = Math.floor(position);
  if (i < 0 || i + 1 >= values.length) {
    return 0;
  }
  const frac = position - i;
  return values[i] * (1 - frac) + values[i + 1] * frac;
}

function autocorrelation(envelope: Float32Array, lag: number): number {
  let sum = 0;
  for (let i = 0; i + lag < envelope.length; i++) {
    sum += envelope[i] * envelope[i + lag];
  }
  return sum / Math.max(1, envelope.length - lag);
}

/** Sum of the envelope along a pulse train with this period and phase (in frames). */
function combScore(
  envelope: Float32Array,
  period: number,
  phase: number,
): number {
  let sum = 0;
  let beats = 0;
  for (let t = phase; t < envelope.length - 1; t += period) {
    sum += interpolate(envelope, t);
    beats++;
  }
  return beats > 0 ? sum / beats : 0;
}

/** Best phase in [0, period) and its score, refined between frames. */
function bestPhase(envelope: Float32Array, period: number) {
  const steps = Math.ceil(period);
  const scores = new Float64Array(steps);
  let best = 0;
  let total = 0;
  for (let p = 0; p < steps; p++) {
    scores[p] = combScore(envelope, period, p);
    total += scores[p];
    if (scores[p] > scores[best]) {
      best = p;
    }
  }

  const left = scores[(best - 1 + steps) % steps];
  const right = scores[(best + 1) % steps];
  const curvature = left - 2 * scores[best] + right;
  const shift = curvature < 0 ? (0.5 * (left - right)) / curvature : 0;

  return {
    phase: best + Math.max(-0.5, Math.min(0.5, shift)),
    score: scores[best],
    mean: total / steps,
  };
}

/**
 * Finds the tempo and beat grid of a mono signal. Assumes a steady tempo,
 * as in most electronic, dance and pop tracks. Returns null for silence or
 * clips too short to tell.
 */
export function detectTempo(
  signal: Float32Array,
  sampleRate: number,
): TempoEstimate | null {
  const { full: envelope, low } = onsetEnvelopes(signal, sampleRate);
  const frameRate = sampleRate / HOP;
  if (envelope.length < frameRate * 6) {
    return null;
  }

  // 1. Coarse tempo from autocorrelation, nudged towards common tempos.
  const minLag = Math.floor((frameRate * 60) / MAX_BPM);
  const maxLag = Math.ceil((frameRate * 60) / MIN_BPM);
  const ac = new Float64Array(maxLag * 2 + 2);
  for (let lag = minLag; lag < ac.length; lag++) {
    ac[lag] = autocorrelation(envelope, lag);
  }

  let coarseLag = 0;
  let coarseScore = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (frameRate * 60) / lag;
    const prior = Math.exp(-0.5 * Math.log2(bpm / PREFERRED_BPM) ** 2);
    const score = prior * (ac[lag] + 0.5 * ac[2 * lag]);
    if (score > coarseScore) {
      coarseScore = score;
      coarseLag = lag;
    }
  }
  if (coarseScore <= 0) {
    return null;
  }

  // 2. Fine tempo: the pulse train that lines up best across the whole track.
  const coarseBpm = (frameRate * 60) / coarseLag;
  let best = { bpm: coarseBpm, phase: 0, score: -1, mean: 0 };
  const scoreAt = (bpm: number) => {
    const result = bestPhase(envelope, (frameRate * 60) / bpm);
    if (result.score > best.score) {
      best = { bpm, ...result };
    }
    return result.score;
  };
  for (let bpm = coarseBpm * 0.96; bpm <= coarseBpm * 1.04; bpm += 0.05) {
    scoreAt(bpm);
  }
  const center = best.bpm;
  for (let bpm = center - 0.05; bpm <= center + 0.05; bpm += 0.005) {
    scoreAt(bpm);
  }

  // 3. Beat vs. off-beat: the grid can lock onto hi-hats between the kicks.
  //    Kicks carry the low end, so keep whichever half of the beat has more of it.
  const period = (frameRate * 60) / best.bpm;
  const offBeat = (best.phase + period / 2) % period;
  const onBeatPhase =
    combScore(low, period, offBeat) > combScore(low, period, best.phase) * 1.1
      ? offBeat
      : best.phase;

  // 4. Downbeat: of the four beats in a bar, take the one with the heaviest low end.
  let downbeat = onBeatPhase;
  let downbeatScore = -1;
  for (let j = 0; j < 4; j++) {
    const phase = onBeatPhase + j * period;
    const score =
      combScore(low, period * 4, phase) +
      combScore(envelope, period * 4, phase);
    if (score > downbeatScore * 1.05) {
      downbeatScore = score;
      downbeat = phase;
    }
  }

  const coarseBeat = (downbeat * HOP + WINDOW / 2) / sampleRate;
  const firstBeat = refineBeatPhase(signal, sampleRate, best.bpm, coarseBeat);
  const confidence =
    best.mean > 0 ? Math.min(1, (best.score / best.mean - 1) / 4) : 0;

  return {
    bpm: Math.round(best.bpm * 100) / 100,
    firstBeat: Math.round(firstBeat * 1000) / 1000,
    confidence: Math.round(confidence * 100) / 100,
  };
}
