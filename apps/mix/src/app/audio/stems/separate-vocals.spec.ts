import {
  RunModel,
  SEGMENT_SAMPLES,
  SEGMENT_STRIDE,
  SPEC_BINS,
  SPEC_FRAMES,
  countSegments,
  separateVocals,
} from './separate-vocals';

const VOCALS_TIME = 3 * 2 * SEGMENT_SAMPLES;
const PLANE = SPEC_BINS * SPEC_FRAMES;

describe('separateVocals', () => {
  it('covers the song without an extra segment at the end', () => {
    expect(countSegments(1000)).toBe(1);
    expect(countSegments(SEGMENT_SAMPLES)).toBe(1);
    expect(countSegments(SEGMENT_SAMPLES + 1)).toBe(2);
    expect(countSegments(SEGMENT_SAMPLES + SEGMENT_STRIDE)).toBe(2);
    expect(countSegments(SEGMENT_SAMPLES + SEGMENT_STRIDE + 1)).toBe(3);
  });

  it('joins overlapping segments seamlessly and keeps the sides apart', async () => {
    const total = SEGMENT_SAMPLES + SEGMENT_STRIDE + 5000;
    const left = Float32Array.from({ length: total }, (_, i) =>
      Math.sin(i / 50),
    );
    const right = Float32Array.from({ length: total }, (_, i) =>
      Math.cos(i / 80),
    );
    // A model that hears only vocals: the vocal waveform is its input.
    const echo: RunModel = async (waveform) => {
      const time = new Float32Array(4 * 2 * SEGMENT_SAMPLES);
      time.set(waveform, VOCALS_TIME);
      return { time, spectrum: new Float32Array(4 * 4 * PLANE) };
    };
    const progress: number[] = [];

    const vocals = await separateVocals({ left, right }, echo, (ratio) =>
      progress.push(ratio),
    );

    let worst = 0;
    for (let i = 0; i < total; i++) {
      worst = Math.max(
        worst,
        Math.abs(vocals.left[i] - left[i]),
        Math.abs(vocals.right[i] - right[i]),
      );
    }
    expect(worst).toBeLessThan(1e-5);
    expect(progress).toEqual([1 / 3, 2 / 3, 1]);
  });

  it('adds the vocal spectrogram and ignores the other stems', async () => {
    const left = Float32Array.from(
      { length: SEGMENT_SAMPLES },
      (_, i) => Math.sin(i / 30) / 2,
    );
    const right = left.map((value) => -value);
    const viaSpectrum: RunModel = async (_, input) => {
      const spectrum = new Float32Array(4 * 4 * PLANE).fill(0.5, 0, 12 * PLANE);
      spectrum.set(input, 12 * PLANE);
      const time = new Float32Array(4 * 2 * SEGMENT_SAMPLES);
      return { time: time.fill(0.5, 0, VOCALS_TIME), spectrum };
    };

    const vocals = await separateVocals(
      { left, right },
      viaSpectrum,
      () => undefined,
    );

    for (let i = 10000; i < SEGMENT_SAMPLES - 10000; i += 997) {
      expect(vocals.left[i]).toBeCloseTo(left[i], 2);
      expect(vocals.right[i]).toBeCloseTo(right[i], 2);
    }
  });
});
