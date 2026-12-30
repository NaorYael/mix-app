import { COMMON_FORMAT } from './set-mix-utils';

export interface TrackEditOptions {
  /** Where the first track stops and the second one starts, in seconds. */
  cutAt: number;
  /** How long the reverb rings over the second track, in seconds. 0 is a dry cut. */
  reverbSeconds: number;
  /** Reverb loudness, 0..1. */
  reverbAmount: number;
  /** Position inside the second track to start playing from, in seconds. */
  startFrom: number;
}

export const MAX_REVERB_SECONDS = 8;

const SAMPLE_RATE = 44100;
/** The reverb swells over this much audio before the cut, so the tail doesn't appear from nowhere. */
const REVERB_BUILD_SECONDS = 2;
/** FFmpeg's exp fade drops ~100 dB over its length; stretched, the tail drops ~60 dB over `reverbSeconds`. */
const DECAY_STRETCH = 5 / 3;
/** Just long enough to avoid a click where the audio is cut. */
const DECLICK_SECONDS = 0.01;

/** Reads "44", "0:44", "1:02.5" or "1:02:03" as seconds, or null if it isn't a time. */
export function parseTimecode(value: string): number | null {
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const [, hours, minutes, seconds] = match;
  if (minutes !== undefined && Number(seconds) >= 60) {
    return null;
  }
  if (hours !== undefined && Number(minutes) >= 60) {
    return null;
  }
  return (
    Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds)
  );
}

export function estimateEditDuration(
  secondDuration: number | null,
  options: TrackEditOptions,
): number | null {
  if (secondDuration === null) {
    return null;
  }
  return (
    options.cutAt +
    Math.max(secondDuration - options.startFrom, options.reverbSeconds)
  );
}

/**
 * Cuts the first input at `cutAt`, rings its last moments out through a reverb,
 * and starts the second input exactly on the cut. The result is labelled `[out]`.
 */
export function buildEditFilter(options: TrackEditOptions): string {
  const { cutAt, reverbSeconds, reverbAmount, startFrom } = options;
  const hasReverb = reverbSeconds > 0 && reverbAmount > 0;
  const fadeStart = Math.max(0, cutAt - DECLICK_SECONDS);

  const first =
    `[0:a]asetpts=PTS-STARTPTS,atrim=end=${cutAt},${COMMON_FORMAT},` +
    `afade=t=out:st=${fadeStart}:d=${DECLICK_SECONDS}`;
  // Leading silence is skipped, otherwise the second track is audibly late on the cut.
  const second =
    `[1:a]asetpts=PTS-STARTPTS,atrim=start=${startFrom},` +
    `silenceremove=start_periods=1:start_threshold=-40dB,` +
    `asetpts=PTS-STARTPTS,${COMMON_FORMAT},` +
    `adelay=delays=${Math.round(cutAt * SAMPLE_RATE)}S:all=1[second]`;

  if (!hasReverb) {
    return [`${first}[first]`, second, mix(['first', 'second'])].join(';');
  }

  const build = Math.min(REVERB_BUILD_SECONDS, cutAt);
  const sendStart = cutAt - build;
  const noise = (seed: number, label: string) =>
    `anoisesrc=d=${reverbSeconds}:c=white:r=${SAMPLE_RATE}:seed=${seed},` +
    `afade=t=out:st=0:d=${reverbSeconds * DECAY_STRETCH}:curve=exp,` +
    `afade=t=out:st=0:d=${reverbSeconds}:curve=qsin[${label}]`;

  return [
    `${first},asplit=2[first][send]`,
    second,
    // Decaying noise, different on each side, is the impulse response of a wide, smooth hall.
    noise(1, 'left'),
    noise(2, 'right'),
    `[left][right]join=inputs=2:channel_layout=stereo,lowpass=f=7000,${COMMON_FORMAT}[hall]`,
    `[send]atrim=start=${sendStart},asetpts=PTS-STARTPTS,` +
      `afade=t=in:st=0:d=${build}:curve=qua,highpass=f=200,` +
      `apad=pad_dur=${reverbSeconds}[dry]`,
    `[dry][hall]afir=gtype=gn,volume=${reverbAmount},${COMMON_FORMAT},` +
      `adelay=delays=${Math.round(sendStart * SAMPLE_RATE)}S:all=1[tail]`,
    mix(['first', 'tail', 'second']),
  ].join(';');
}

function mix(labels: string[]): string {
  return (
    `${labels.map((label) => `[${label}]`).join('')}` +
    `amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,` +
    `alimiter=limit=0.97:level=disabled[out]`
  );
}

export function buildEditArgs(
  [first, second]: string[],
  options: TrackEditOptions,
  outputPath: string,
): string[] {
  return [
    '-i',
    first,
    '-i',
    second,
    '-filter_complex',
    buildEditFilter(options),
    '-map',
    '[out]',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '320k',
    outputPath,
  ];
}
