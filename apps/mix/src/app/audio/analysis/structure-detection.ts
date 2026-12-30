export type SectionKind = 'intro' | 'main' | 'breakdown' | 'outro';

export interface TrackSection {
  kind: SectionKind;
  /** First bar of the section, counted from the first downbeat. */
  startBar: number;
  /** Bar after the last one in the section. */
  endBar: number;
}

export interface TrackStructure {
  /** Whole bars from the first downbeat to the end of the track. */
  barCount: number;
  /** Loudness of each bar, 0..1 relative to the loudest. */
  barEnergy: number[];
  /** Bars before the track first reaches full energy (its first drop). 0 if it starts at full energy. */
  introBars: number;
  /** Bars after the track last leaves full energy. 0 if it ends at full energy. */
  outroBars: number;
  sections: TrackSection[];
}

/** Music is built in phrases of 4 bars; sections are found at that granularity. */
export const PHRASE_BARS = 4;
/** A phrase counts as full energy at this share of a typical loud phrase. */
const LOUD_SHARE = 0.72;
const LOW_BAND_HZ = 150;

/**
 * Energy of each whole bar from the first downbeat: half overall loudness,
 * half low end (kick and bass), so a breakdown with loud pads but no drums
 * still reads as a dip.
 */
export function barEnergies(
  signal: Float32Array,
  sampleRate: number,
  bpm: number,
  firstBeat: number,
): number[] {
  const barSamples = ((4 * 60) / bpm) * sampleRate;
  const start = firstBeat * sampleRate;
  const barCount = Math.max(
    0,
    Math.floor((signal.length - start) / barSamples),
  );
  const alpha = 1 - Math.exp((-2 * Math.PI * LOW_BAND_HZ) / sampleRate);
  const full: number[] = [];
  const low: number[] = [];

  let lowState = 0;
  for (let i = 0; i < Math.floor(start) && i < signal.length; i++) {
    lowState += alpha * (signal[i] - lowState);
  }
  for (let bar = 0; bar < barCount; bar++) {
    const from = Math.floor(start + bar * barSamples);
    const to = Math.floor(start + (bar + 1) * barSamples);
    let sum = 0;
    let lowSum = 0;
    for (let i = from; i < to; i++) {
      const x = signal[i];
      lowState += alpha * (x - lowState);
      sum += x * x;
      lowSum += lowState * lowState;
    }
    full.push(Math.sqrt(sum / (to - from)));
    low.push(Math.sqrt(lowSum / (to - from)));
  }

  const maxFull = Math.max(1e-9, ...full);
  const maxLow = Math.max(1e-9, ...low);
  return full.map((f, i) => 0.5 * (f / maxFull) + 0.5 * (low[i] / maxLow));
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

/**
 * Splits a track into intro, main parts, breakdowns and outro from its bar
 * energies, in whole 4-bar phrases.
 */
export function segmentBars(barEnergy: number[]): TrackStructure {
  const barCount = barEnergy.length;
  const phrases: { start: number; end: number; energy: number }[] = [];
  for (let start = 0; start < barCount; start += PHRASE_BARS) {
    const end = Math.min(barCount, start + PHRASE_BARS);
    const slice = barEnergy.slice(start, end);
    phrases.push({
      start,
      end,
      energy: slice.reduce((s, v) => s + v, 0) / slice.length,
    });
  }

  const empty: TrackStructure = {
    barCount,
    barEnergy,
    introBars: 0,
    outroBars: 0,
    sections:
      barCount > 0 ? [{ kind: 'main', startBar: 0, endBar: barCount }] : [],
  };
  if (phrases.length < 3) {
    return empty;
  }

  const threshold =
    LOUD_SHARE *
    percentile(
      phrases.map((p) => p.energy),
      0.8,
    );
  const loud = phrases.map((p) => p.energy >= threshold);
  const first = loud.indexOf(true);
  const last = loud.lastIndexOf(true);
  if (first < 0) {
    return empty;
  }

  const sections: TrackSection[] = [];
  const push = (kind: SectionKind, startBar: number, endBar: number) => {
    const previous = sections[sections.length - 1];
    if (previous && previous.kind === kind) {
      previous.endBar = endBar;
    } else if (endBar > startBar) {
      sections.push({ kind, startBar, endBar });
    }
  };

  push('intro', 0, phrases[first].start);
  for (let p = first; p <= last; p++) {
    push(loud[p] ? 'main' : 'breakdown', phrases[p].start, phrases[p].end);
  }
  push('outro', phrases[last].end, barCount);

  return {
    barCount,
    barEnergy,
    introBars: phrases[first].start,
    outroBars: barCount - phrases[last].end,
    sections,
  };
}

export function detectStructure(
  signal: Float32Array,
  sampleRate: number,
  bpm: number,
  firstBeat: number,
): TrackStructure {
  return segmentBars(barEnergies(signal, sampleRate, bpm, firstBeat));
}
