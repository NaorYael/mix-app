import type { TrackStructure } from './analysis/structure-detection';

/** FFmpeg `acrossfade` curve names offered in the UI. */
export type CrossfadeCurve = 'qsin' | 'tri' | 'exp';

export interface SetTrack {
  id: string;
  file: File;
  name: string;
  size: number;
  /** Seconds, or null while unknown / unreadable. */
  duration: number | null;
  analysis?: TrackAnalysis | null;
  analysisState?: AnalysisState;
}

export interface SetMixOptions {
  /** Overlap between consecutive tracks, in seconds. 0 means a hard cut. */
  crossfadeSeconds: number;
  curve: CrossfadeCurve;
}

export type SetMixStatus = 'idle' | 'mixing' | 'completed' | 'failed';

/** What the analyzer found out about one track. */
export interface TrackAnalysis {
  duration: number;
  bpm: number | null;
  /** Seconds to the first downbeat of the beat grid. */
  firstBeat: number | null;
  /** 0..1; under ~0.15 the beat grid is a guess. */
  tempoConfidence: number;
  key: string | null;
  /** Camelot code, for example "8A". */
  camelot: string | null;
  /** Intro, drops, breakdowns and outro on the bar grid; null without a beat grid. */
  structure?: TrackStructure | null;
}

export type AnalysisState = 'pending' | 'done' | 'failed';

export type SetMixMode = 'dj' | 'crossfade';

export interface DjMixOptions {
  /** Tempo every beat-matched track is stretched to; null picks the median of the tracks. */
  setBpm: number | null;
  /** Length of a beat-matched transition, in 4/4 bars. */
  bars: number;
  /** Swap the low end halfway through a transition, so two kick drums never play at once. */
  bassSwap: boolean;
  /** Largest tempo change applied to a track, as a fraction (0.08 = ±8%). */
  maxStretch: number;
  /**
   * Blend over the outgoing track's outro and the incoming track's intro, so the
   * next drop lands as the last track ends. Off: always the last `bars` bars.
   */
  phraseAware?: boolean;
  /** Used when a transition can't be beat-matched (tempo too far, no beat found). */
  fallbackCrossfadeSeconds: number;
  curve: CrossfadeCurve;
}
