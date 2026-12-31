import { hasWavHeader } from '../file-utils';
import { encodeWav, sharedGain, subtractVocals } from './stem-wav';

const stereo = (left: number[], right: number[]) => ({
  left: Float32Array.from(left),
  right: Float32Array.from(right),
});

describe('stem WAVs', () => {
  it('leaves the song without its vocals', () => {
    const rest = subtractVocals(
      stereo([0.75, 0.5], [0, -0.5]),
      stereo([0.25, 0.5], [0.5, 0]),
    );
    expect([...rest.left, ...rest.right]).toEqual([0.5, 0, -0.5, -0.5]);
  });

  it('turns every stem down together when one would clip', () => {
    const quiet = stereo([0.1], [0.2]);
    expect(sharedGain([quiet])).toBe(1);
    expect(sharedGain([quiet, stereo([0], [-1.9])])).toBeCloseTo(0.5);
  });

  it('writes 16-bit stereo', () => {
    const wav = encodeWav(stereo([0.5, 2], [-0.5, -2]), 1);
    const view = new DataView(wav);

    expect(hasWavHeader(wav)).toBe(true);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(40, true)).toBe(8);
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([
      16384, -16383, 32767, -32767,
    ]);
  });
});
