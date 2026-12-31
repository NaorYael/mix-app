import { prepareModelInput, standaloneIspec } from 'demucs-web/processor';
import { StereoAudio } from './stem.model';

/** The model always sees exactly this many samples (7.8 s at 44.1 kHz). */
export const SEGMENT_SAMPLES = 343980;
/** Consecutive segments overlap by a quarter and are cross-faded, which hides the seams. */
export const SEGMENT_STRIDE = Math.floor(SEGMENT_SAMPLES * 0.75);
export const SPEC_BINS = 2048;
export const SPEC_FRAMES = 336;

/** The model's stems are drums, bass, other, vocals. */
const VOCALS = 3;

export interface ModelOutput {
  /** [stem][side][sample] */
  time: Float32Array;
  /** [stem][left re, left im, right re, right im][bin][frame] */
  spectrum: Float32Array;
}

export type RunModel = (
  waveform: Float32Array,
  spectrum: Float32Array,
) => Promise<ModelOutput>;

export function countSegments(samples: number): number {
  return (
    1 + Math.max(0, Math.ceil((samples - SEGMENT_SAMPLES) / SEGMENT_STRIDE))
  );
}

/** Extracts the vocals, segment by segment. Only the vocal stem is rebuilt, to save time and memory. */
export async function separateVocals(
  { left, right }: StereoAudio,
  runModel: RunModel,
  onProgress: (ratio: number) => void,
): Promise<StereoAudio> {
  const total = left.length;
  const vocals = {
    left: new Float32Array(total),
    right: new Float32Array(total),
  };
  const weights = new Float32Array(total);
  const segments = countSegments(total);

  for (let segment = 0; segment < segments; segment++) {
    const start = segment * SEGMENT_STRIDE;
    const length = Math.min(SEGMENT_SAMPLES, total - start);
    // prepareModelInput pads a short last segment with silence.
    const input = prepareModelInput(
      left.subarray(start, start + length),
      right.subarray(start, start + length),
    );
    const output = await runModel(input.waveform, input.magSpec);
    const part = vocalsOf(output);

    const fade = SEGMENT_STRIDE / 2;
    for (let i = 0; i < length; i++) {
      const weight = Math.min((i + 1) / fade, (length - i) / fade, 1);
      vocals.left[start + i] += part.left[i] * weight;
      vocals.right[start + i] += part.right[i] * weight;
      weights[start + i] += weight;
    }
    onProgress((segment + 1) / segments);
  }

  for (let i = 0; i < total; i++) {
    vocals.left[i] /= weights[i];
    vocals.right[i] /= weights[i];
  }
  return vocals;
}

/** The model predicts part of each stem as a waveform and part as a spectrogram; the stem is their sum. */
function vocalsOf({ time, spectrum }: ModelOutput): StereoAudio {
  const plane = SPEC_BINS * SPEC_FRAMES;
  const planeAt = (index: number) =>
    spectrum.subarray(
      (VOCALS * 4 + index) * plane,
      (VOCALS * 4 + index + 1) * plane,
    );
  const { left, right } = standaloneIspec(
    {
      leftReal: planeAt(0),
      leftImag: planeAt(1),
      rightReal: planeAt(2),
      rightImag: planeAt(3),
    },
    SEGMENT_SAMPLES,
  );

  const offset = VOCALS * 2 * SEGMENT_SAMPLES;
  for (let i = 0; i < SEGMENT_SAMPLES; i++) {
    left[i] += time[offset + i];
    right[i] += time[offset + SEGMENT_SAMPLES + i];
  }
  return { left, right };
}
