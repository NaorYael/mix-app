import { magnitudeSpectrum } from './fft';

export interface KeyEstimate {
  /** For example "A minor". */
  name: string;
  /** Camelot wheel code DJs use for harmonic mixing, for example "8A". */
  camelot: string;
  /** 0..1 correlation of the best key with the track's pitch profile. */
  confidence: number;
}

const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
];

// Krumhansl–Kessler key profiles, starting at the tonic.
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

// Camelot number for each tonic pitch class (C = 0).
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

const FRAME = 8192;
// Starts above the kick drum, whose thump would otherwise read as a note. Bass lines still count through their overtones.
const MIN_HZ = 130;
const MAX_HZ = 2000;

/** Energy per pitch class (C..B), normalised to sum to 1. */
export function chromagram(signal: Float32Array, sampleRate: number): number[] {
  const chroma = new Array(12).fill(0);
  const spectrum = new Float64Array(FRAME / 2 + 1);
  const binHz = sampleRate / FRAME;
  const firstBin = Math.ceil(MIN_HZ / binHz);
  const lastBin = Math.min(FRAME / 2, Math.floor(MAX_HZ / binHz));
  const pitchClass = new Int8Array(lastBin + 1);
  for (let b = firstBin; b <= lastBin; b++) {
    const midi = 69 + 12 * Math.log2((b * binHz) / 440);
    pitchClass[b] = ((Math.round(midi) % 12) + 12) % 12;
  }

  for (let offset = 0; offset + FRAME <= signal.length; offset += FRAME) {
    magnitudeSpectrum(signal, offset, FRAME, spectrum);
    for (let b = firstBin; b <= lastBin; b++) {
      chroma[pitchClass[b]] += Math.sqrt(spectrum[b]);
    }
  }

  const total = chroma.reduce((sum, v) => sum + v, 0);
  return total > 0 ? chroma.map((v) => v / total) : chroma;
}

function correlation(a: number[], b: number[]): number {
  const meanA = a.reduce((s, v) => s + v, 0) / a.length;
  const meanB = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - meanA) * (b[i] - meanB);
    denA += (a[i] - meanA) ** 2;
    denB += (b[i] - meanB) ** 2;
  }
  return denA > 0 && denB > 0 ? num / Math.sqrt(denA * denB) : 0;
}

export function keyFromChroma(chroma: number[]): KeyEstimate | null {
  if (chroma.every((v) => v === 0)) {
    return null;
  }

  let best: KeyEstimate | null = null;
  let bestScore = -Infinity;
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = chroma.map((_, i) => chroma[(i + tonic) % 12]);
    for (const minor of [false, true]) {
      const score = correlation(rotated, minor ? MINOR_PROFILE : MAJOR_PROFILE);
      if (score > bestScore) {
        bestScore = score;
        best = {
          name: `${NOTE_NAMES[tonic]} ${minor ? 'minor' : 'major'}`,
          camelot: `${(minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[tonic]}${minor ? 'A' : 'B'}`,
          confidence: 0,
        };
      }
    }
  }

  if (best) {
    best.confidence = Math.round(Math.max(0, bestScore) * 100) / 100;
  }
  return best;
}

/** Estimates a track's musical key from a mono signal. */
export function detectKey(
  signal: Float32Array,
  sampleRate: number,
): KeyEstimate | null {
  return keyFromChroma(chromagram(signal, sampleRate));
}

/**
 * Steps between two Camelot codes on the wheel: 0 is the same key; keys one
 * step apart (±1 number, or the relative major/minor) mix without clashing.
 */
export function camelotDistance(a: string, b: string): number {
  const pa = /^(\d{1,2})([AB])$/.exec(a);
  const pb = /^(\d{1,2})([AB])$/.exec(b);
  if (!pa || !pb) {
    return 6;
  }
  const diff = Math.abs(Number(pa[1]) - Number(pb[1])) % 12;
  const around = Math.min(diff, 12 - diff);
  return around + (pa[2] === pb[2] ? 0 : 1);
}

export function isHarmonicMatch(a: string, b: string): boolean {
  return camelotDistance(a, b) <= 1;
}
