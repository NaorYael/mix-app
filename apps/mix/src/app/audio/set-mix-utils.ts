import { CrossfadeCurve, SetMixOptions } from './set-mix.model';

const SUPPORTED_AUDIO_EXTENSION = /\.(wav|mp3|flac|m4a|aac|ogg|opus)$/i;

/** Longest crossfade offered, in seconds. */
export const MAX_CROSSFADE_SECONDS = 30;

/** Every track is converted to this format before mixing, so crossfades always line up. */
export const COMMON_FORMAT =
  'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';

export const UNSUPPORTED_AUDIO_MESSAGE =
  'Only WAV, MP3, FLAC, M4A, AAC, OGG and OPUS files are supported.';

export function isSupportedAudioFile(fileName: string): boolean {
  return SUPPORTED_AUDIO_EXTENSION.test(fileName);
}

export function fileExtension(fileName: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(fileName);
  return match ? match[1].toLowerCase() : 'audio';
}

/**
 * Builds an FFmpeg filter graph that joins `count` inputs in order.
 * With a crossfade, each pair overlaps by `crossfadeSeconds` using `acrossfade`;
 * with 0 seconds, the tracks are simply concatenated.
 * The result is always labelled `[out]`.
 */
export function buildSetFilter(count: number, options: SetMixOptions): string {
  if (count < 1) {
    throw new Error('Add at least one track to build a set.');
  }

  const normalize = Array.from(
    { length: count },
    (_, i) => `[${i}:a]${COMMON_FORMAT}[a${i}]`,
  );

  if (count === 1) {
    return `[0:a]${COMMON_FORMAT}[out]`;
  }

  const seconds = Math.max(0, options.crossfadeSeconds);

  if (seconds === 0) {
    const inputs = normalize.map((_, i) => `[a${i}]`).join('');
    return [...normalize, `${inputs}concat=n=${count}:v=0:a=1[out]`].join(';');
  }

  const fades: string[] = [];
  let previous = 'a0';
  for (let i = 1; i < count; i++) {
    const label = i === count - 1 ? 'out' : `x${i}`;
    fades.push(
      `[${previous}][a${i}]acrossfade=d=${seconds}:c1=${options.curve}:c2=${options.curve}[${label}]`,
    );
    previous = label;
  }

  return [...normalize, ...fades].join(';');
}

export function buildSetArgs(
  inputPaths: string[],
  options: SetMixOptions,
  outputPath: string,
): string[] {
  return [
    ...inputPaths.flatMap((path) => ['-i', path]),
    '-filter_complex',
    buildSetFilter(inputPaths.length, options),
    '-map',
    '[out]',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '320k',
    outputPath,
  ];
}

/** Length of the finished set, or null if any track length is unknown. */
export function estimateSetDuration(
  durations: (number | null)[],
  crossfadeSeconds: number,
): number | null {
  if (durations.length === 0 || durations.some((d) => d === null)) {
    return null;
  }

  const total = (durations as number[]).reduce((sum, d) => sum + d, 0);
  return Math.max(0, total - crossfadeSeconds * (durations.length - 1));
}

/**
 * Longest crossfade that still sounds right: no more than half of the
 * shortest track, so a track never fades out before it has fully faded in.
 */
export function maxCrossfadeFor(durations: (number | null)[]): number {
  const known = durations.filter((d): d is number => d !== null && d > 0);
  if (known.length === 0) {
    return MAX_CROSSFADE_SECONDS;
  }

  return Math.min(MAX_CROSSFADE_SECONDS, Math.floor(Math.min(...known) / 2));
}

/** Reads `time=HH:MM:SS.xx` from an FFmpeg progress log line. */
export function parseFfmpegTime(line: string): number | null {
  const match = /time=\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(line);
  if (!match) {
    return null;
  }

  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) {
    return '--:--';
  }

  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');

  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  ) {
    return items;
  }

  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function toSetFilename(name: string): string {
  const cleaned = name.trim().replace(/[\\/:*?"<>|]+/g, '-');
  const base = cleaned.replace(/\.mp3$/i, '') || 'my-set';
  return `${base}.mp3`;
}

export const CROSSFADE_CURVES: { value: CrossfadeCurve; label: string }[] = [
  { value: 'qsin', label: 'Smooth' },
  { value: 'tri', label: 'Linear' },
  { value: 'exp', label: 'Late drop' },
];
