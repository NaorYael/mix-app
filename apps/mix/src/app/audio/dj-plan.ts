import { isHarmonicMatch } from './analysis/key-detection';
import { PHRASE_BARS } from './analysis/structure-detection';
import { CrossfadeCurve, DjMixOptions, TrackAnalysis } from './set-mix.model';

/** How one track is played in the set. Times are seconds. */
export interface DjTrackPlan {
  /** Cut from the start of the original file (lands on a downbeat when beat-matched in). */
  trimStart: number;
  /** Where to stop in the original file (on a bar line when beat-matched out); null plays to the end. */
  trimEnd: number | null;
  /** FFmpeg atempo factor; 1 leaves the tempo alone. */
  tempo: number;
  /** Tempo the track plays at in the set, if known. */
  playingBpm: number | null;
  /** Length after trimming and stretching, if known. */
  playLength: number | null;
  /** Ranges of the stretched track (seconds) where the low end is removed. */
  bassCuts: [number, number][];
}

export interface DjTransitionPlan {
  kind: 'beatmatch' | 'crossfade' | 'cut';
  overlap: number;
  /** Bars of the beat-matched blend, or null for a plain crossfade. */
  bars: number | null;
  /** Why the transition was not beat-matched. */
  reason: string | null;
  /** Whether the keys mix without clashing, or null if a key is unknown. */
  harmonic: boolean | null;
  /**
   * Which sections the blend rides: the outgoing track's outro, the incoming
   * track's intro (its drop lands as the blend ends), both, or neither (null).
   */
  phrase: 'outro-intro' | 'outro' | 'intro' | null;
}

interface PairChoice {
  bars: number;
  useOutro: boolean;
  useIntro: boolean;
}

export interface DjSetPlan {
  setBpm: number | null;
  tracks: DjTrackPlan[];
  transitions: DjTransitionPlan[];
  totalDuration: number | null;
}

export interface DjPlanInput {
  duration: number | null;
  analysis: TrackAnalysis | null | undefined;
}

/** Below this, the beat grid is too unsure to line up kicks on. */
export const MIN_TEMPO_CONFIDENCE = 0.1;
/** A transition never takes more than this share of either track. */
const MAX_OVERLAP_SHARE = 0.45;
/** Kept off the very end of a file, where decoders sometimes pad or drop a few samples. */
const END_MARGIN = 0.05;
const BASS_CUT_HZ = 220;

const OUTPUT_SAMPLE_RATE = 44100;

const COMMON_FORMAT =
  'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';

/** Brings a tempo into the same octave as `reference` (e.g. 64 → 128 next to 125). */
export function normalizeBpm(bpm: number, reference: number): number {
  let value = bpm;
  while (value < reference / Math.SQRT2) {
    value *= 2;
  }
  while (value > reference * Math.SQRT2) {
    value /= 2;
  }
  return value;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The tempo most tracks agree on: the median, after folding half/double tempos together. */
export function suggestSetBpm(
  analyses: (TrackAnalysis | null | undefined)[],
): number | null {
  const bpms = analyses
    .filter(
      (a): a is TrackAnalysis =>
        !!a && a.bpm !== null && a.tempoConfidence >= MIN_TEMPO_CONFIDENCE,
    )
    .map((a) => a.bpm as number);
  if (bpms.length === 0) {
    return null;
  }
  const reference = median(bpms);
  return (
    Math.round(median(bpms.map((b) => normalizeBpm(b, reference))) * 10) / 10
  );
}

/** Longest blend picked from a track's intro or outro, in bars. */
const MAX_PHRASE_BARS = 32;

/** Rounds a section length down to a standard phrase: 4, 8, 16 or 32 bars. */
export function phraseLength(bars: number): number {
  let length = PHRASE_BARS;
  while (length * 2 <= Math.min(bars + 0.01, MAX_PHRASE_BARS)) {
    length *= 2;
  }
  return length;
}

const round = (value: number) => Math.round(value * 10000) / 10000;

export function planDjSet(
  inputs: DjPlanInput[],
  options: DjMixOptions,
): DjSetPlan {
  const setBpm = options.setBpm ?? suggestSetBpm(inputs.map((i) => i.analysis));

  const prepared = inputs.map((input) => {
    const a = input.analysis;
    const duration = a?.duration ?? input.duration;
    const bpm = a?.bpm != null && setBpm ? normalizeBpm(a.bpm, setBpm) : null;
    let reason: string | null = null;

    if (!a) {
      reason = 'Not analysed';
    } else if (
      bpm === null ||
      a.firstBeat === null ||
      a.tempoConfidence < MIN_TEMPO_CONFIDENCE
    ) {
      reason = 'No steady beat found';
    } else if (!duration) {
      reason = 'Unknown length';
    } else if (setBpm && Math.abs(setBpm / bpm - 1) > options.maxStretch) {
      reason = `${Math.round(bpm)} BPM is too far from ${setBpm} BPM`;
    }

    return {
      duration,
      bpm,
      firstBeat: a?.firstBeat ?? null,
      camelot: a?.camelot ?? null,
      rawBpm: a?.bpm ?? null,
      structure: a?.structure ?? null,
      reason,
      tempo: reason === null && bpm && setBpm ? setBpm / bpm : 1,
    };
  });

  const matched = (i: number) => prepared[i].reason === null;
  const phraseAware = options.phraseAware !== false;
  const barSeconds = setBpm ? (4 * 60) / setBpm : 0;

  /** Where the track's sections sit, in seconds of the original file. */
  const sections = (i: number) => {
    const p = prepared[i];
    const s = p.structure;
    if (!phraseAware || !s || !p.rawBpm || p.firstBeat === null || !p.bpm) {
      return null;
    }
    const rawBar = (4 * 60) / p.rawBpm;
    const bar = (4 * 60) / p.bpm;
    return {
      introEnd: p.firstBeat + s.introBars * rawBar,
      outroStart: p.firstBeat + (s.barCount - s.outroBars) * rawBar,
      // Lengths in bars of the set's grid (differs from the file's if its tempo was doubled/halved).
      introBars: (s.introBars * rawBar) / bar,
      outroBars: (s.outroBars * rawBar) / bar,
    };
  };

  // 1. For each beat-matched pair, choose the blend length and whether it rides the outro/intro.
  const pairs: (PairChoice | null)[] = [];
  const tooShort: boolean[] = [];
  for (let i = 0; i < prepared.length - 1; i++) {
    if (!setBpm || !matched(i) || !matched(i + 1)) {
      pairs.push(null);
      tooShort.push(false);
      continue;
    }
    const aOut = sections(i)?.outroBars ?? 0;
    const bIn = sections(i + 1)?.introBars ?? 0;
    const fits = [aOut, bIn].filter((b) => b >= PHRASE_BARS - 0.01);
    let bars = fits.length ? phraseLength(Math.min(...fits)) : options.bars;

    const lengths = [i, i + 1].map((k) => {
      const p = prepared[k];
      return p.duration
        ? (p.duration - (p.firstBeat ?? 0)) / p.tempo
        : Infinity;
    });
    const room = MAX_OVERLAP_SHARE * Math.min(...lengths);
    while (bars >= 1 && bars * barSeconds > room) {
      bars /= 2;
    }
    if (bars < 1) {
      pairs.push(null);
      tooShort.push(true);
      continue;
    }
    pairs.push({
      bars,
      useOutro: aOut >= bars - 0.01,
      useIntro: bIn >= bars - 0.01,
    });
    tooShort.push(false);
  }

  // 2. Trim each beat-matched edge onto the grid. Riding the outro: play up to
  //    `bars` into it. Riding the intro: start `bars` before the drop, so the
  //    drop lands as the previous track is cut.
  const tracks: DjTrackPlan[] = prepared.map((p, i) => {
    const inPair = i > 0 ? pairs[i - 1] : null;
    const outPair = i < prepared.length - 1 ? pairs[i] : null;
    const sec = sections(i);
    let trimStart = 0;
    let trimEnd: number | null = null;

    if (p.bpm && p.firstBeat !== null && p.duration) {
      const bar = (4 * 60) / p.bpm;
      if (inPair) {
        trimStart =
          inPair.useIntro && sec
            ? Math.max(0, sec.introEnd - inPair.bars * bar)
            : p.firstBeat;
      }
      if (outPair) {
        if (outPair.useOutro && sec) {
          trimEnd = sec.outroStart + outPair.bars * bar;
        } else {
          const bars = Math.floor(
            (p.duration - END_MARGIN - p.firstBeat) / bar,
          );
          trimEnd = p.firstBeat + Math.max(0, bars) * bar;
        }
        trimEnd = Math.min(trimEnd, p.duration - END_MARGIN);
      }
    }

    const end = trimEnd ?? p.duration;
    return {
      trimStart: round(trimStart),
      trimEnd: trimEnd === null ? null : round(trimEnd),
      tempo: round(p.tempo),
      playingBpm: p.bpm ? round(p.bpm * p.tempo) : null,
      playLength: end ? round((end - trimStart) / p.tempo) : null,
      bassCuts: [],
    };
  });

  // 3. Describe each transition and place the bass swaps.
  const transitions: DjTransitionPlan[] = [];
  for (let i = 0; i < tracks.length - 1; i++) {
    const a = tracks[i];
    const b = tracks[i + 1];
    const pair = pairs[i];
    const harmonic =
      prepared[i].camelot && prepared[i + 1].camelot
        ? isHarmonicMatch(
            prepared[i].camelot as string,
            prepared[i + 1].camelot as string,
          )
        : null;

    if (pair) {
      const overlap = round(pair.bars * barSeconds);
      transitions.push({
        kind: 'beatmatch',
        overlap,
        bars: pair.bars,
        reason: null,
        harmonic,
        phrase: pair.useOutro
          ? pair.useIntro
            ? 'outro-intro'
            : 'outro'
          : pair.useIntro
            ? 'intro'
            : null,
      });
      if (options.bassSwap && a.playLength !== null) {
        a.bassCuts.push([
          round(a.playLength - overlap / 2),
          round(a.playLength + 1),
        ]);
        b.bassCuts.push([0, round(overlap / 2)]);
      }
      continue;
    }

    const room =
      a.playLength !== null && b.playLength !== null
        ? MAX_OVERLAP_SHARE * Math.min(a.playLength, b.playLength)
        : Infinity;
    const overlap = round(Math.min(options.fallbackCrossfadeSeconds, room));
    transitions.push({
      kind: overlap > 0 ? 'crossfade' : 'cut',
      overlap: Math.max(0, overlap),
      bars: null,
      reason:
        prepared[i].reason ??
        prepared[i + 1].reason ??
        (tooShort[i] ? 'Tracks too short for a full bar' : null),
      harmonic,
      phrase: null,
    });
  }

  const lengths = tracks.map((t) => t.playLength);
  const totalDuration = lengths.some((l) => l === null)
    ? null
    : (lengths as number[]).reduce((s, l) => s + l, 0) -
      transitions.reduce((s, t) => s + t.overlap, 0);

  return { setBpm, tracks, transitions, totalDuration };
}

function trackChain(track: DjTrackPlan): string {
  // Count time from the first decoded sample, as the analysis does (MP3s often start at 0.025 s).
  const parts: string[] = ['asetpts=PTS-STARTPTS'];
  if (track.trimStart > 0 || track.trimEnd !== null) {
    parts.push(
      `atrim=start=${track.trimStart}${track.trimEnd !== null ? `:end=${track.trimEnd}` : ''}`,
      'asetpts=PTS-STARTPTS',
    );
  }
  if (track.tempo !== 1) {
    parts.push(`atempo=${track.tempo}`);
  }
  parts.push(COMMON_FORMAT);
  if (track.bassCuts.length > 0) {
    const when = track.bassCuts
      .map(([from, to]) => `between(t,${from},${to})`)
      .join('+');
    // Two 2-pole filters in a row: a steep 24 dB/octave cut, like a DJ mixer's low EQ.
    const cut = `highpass=f=${BASS_CUT_HZ}:p=2:enable='${when}'`;
    parts.push(cut, cut);
  }
  return parts.join(',');
}

/**
 * FFmpeg filter graph for a planned set; the result is labelled `[out]`.
 *
 * Every track gets its own fades and is delayed to its start time in the set,
 * then all are summed with `amix`. FFmpeg then reads every file at the same
 * pace and holds only a few frames of each in memory. (Chaining `acrossfade`
 * instead makes FFmpeg 5.1 buffer whole tracks, and a set of full-length songs
 * runs the browser's 2 GB engine out of memory.)
 *
 * Falls back to the chained graph when a track's length is unknown, since the
 * start times can't be placed without it.
 */
export function buildDjFilter(plan: DjSetPlan, curve: CrossfadeCurve): string {
  if (plan.tracks.length === 0) {
    throw new Error('Add at least one track to build a set.');
  }
  if (plan.tracks.length === 1) {
    return `[0:a]${trackChain(plan.tracks[0])}[out]`;
  }
  if (plan.tracks.some((t) => t.playLength === null)) {
    return buildChainedFilter(plan, curve);
  }

  let start = 0;
  const chains = plan.tracks.map((track, i) => {
    const length = track.playLength as number;
    const fadeIn = i > 0 ? plan.transitions[i - 1].overlap : 0;
    const fadeOut =
      i < plan.transitions.length ? plan.transitions[i].overlap : 0;
    const parts = [trackChain(track)];
    if (fadeIn > 0) {
      parts.push(`afade=t=in:st=0:d=${fadeIn}:curve=${curve}`);
    }
    if (fadeOut > 0) {
      parts.push(
        `afade=t=out:st=${round(Math.max(0, length - fadeOut))}:d=${fadeOut}:curve=${curve}`,
      );
    }
    const delay = Math.round(
      (start + atempoLatency(track.tempo)) * OUTPUT_SAMPLE_RATE,
    );
    if (delay > 0) {
      parts.push(`adelay=delays=${delay}S:all=1`);
    }
    start += length - fadeOut;
    return `[${i}:a]${parts.join(',')}[a${i}]`;
  });

  const inputs = plan.tracks.map((_, i) => `[a${i}]`).join('');
  return [
    ...chains,
    `${inputs}amix=inputs=${plan.tracks.length}:duration=longest:dropout_transition=0:normalize=0[out]`,
  ].join(';');
}

/**
 * FFmpeg's atempo outputs its audio this much early (measured on FFmpeg 5.1,
 * the version in the browser engine: 21–25 ms for ±5%). A stretched track is
 * delayed by it so its beats stay on the grid of the unstretched ones.
 */
export function atempoLatency(tempo: number): number {
  return tempo === 1 ? 0 : (23.1 - 34 * (tempo - 1)) / 1000;
}

/** Joins tracks with chained acrossfade/concat. Only for sets whose track lengths are unknown. */
function buildChainedFilter(plan: DjSetPlan, curve: CrossfadeCurve): string {
  const chains = plan.tracks.map((t, i) => `[${i}:a]${trackChain(t)}[a${i}]`);
  const joins: string[] = [];
  let previous = 'a0';
  plan.transitions.forEach((transition, j) => {
    const i = j + 1;
    const label = i === plan.tracks.length - 1 ? 'out' : `x${i}`;
    joins.push(
      transition.kind === 'cut'
        ? `[${previous}][a${i}]concat=n=2:v=0:a=1[${label}]`
        : `[${previous}][a${i}]acrossfade=d=${transition.overlap}:c1=${curve}:c2=${curve}[${label}]`,
    );
    previous = label;
  });
  return [...chains, ...joins].join(';');
}

/**
 * A plain crossfade set (no beat-matching) as a plan, so it can use the
 * memory-friendly timeline graph too. Needs every track's length.
 */
export function planCrossfadeSet(
  durations: number[],
  crossfadeSeconds: number,
): DjSetPlan {
  const tracks: DjTrackPlan[] = durations.map((duration) => ({
    trimStart: 0,
    trimEnd: null,
    tempo: 1,
    playingBpm: null,
    playLength: round(duration),
    bassCuts: [],
  }));
  const transitions: DjTransitionPlan[] = durations.slice(1).map(() => ({
    kind: crossfadeSeconds > 0 ? 'crossfade' : 'cut',
    overlap: Math.max(0, crossfadeSeconds),
    bars: null,
    reason: null,
    harmonic: null,
    phrase: null,
  }));
  const total =
    durations.reduce((sum, d) => sum + d, 0) -
    transitions.reduce((sum, t) => sum + t.overlap, 0);
  return { setBpm: null, tracks, transitions, totalDuration: total };
}

export function buildDjArgs(
  inputPaths: string[],
  plan: DjSetPlan,
  curve: CrossfadeCurve,
  outputPath: string,
): string[] {
  return [
    ...inputPaths.flatMap((path) => ['-i', path]),
    '-filter_complex',
    buildDjFilter(plan, curve),
    '-map',
    '[out]',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '320k',
    outputPath,
  ];
}
