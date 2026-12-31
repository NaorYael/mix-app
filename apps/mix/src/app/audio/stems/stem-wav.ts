import { STEM_SAMPLE_RATE, StereoAudio } from './stem.model';

const HEADER_BYTES = 44;
const BYTES_PER_FRAME = 4;
/** Leaves room for the small overshoots MP3 encoding adds. */
const PEAK_LIMIT = 0.95;

/** What remains of the song without the vocals. Reuses the song's arrays to save memory. */
export function subtractVocals(
  song: StereoAudio,
  vocals: StereoAudio,
): StereoAudio {
  for (let i = 0; i < song.left.length; i++) {
    song.left[i] -= vocals.left[i];
    song.right[i] -= vocals.right[i];
  }
  return song;
}

/** One gain for every stem, so none of them clips and played together they still match the song. */
export function sharedGain(stems: StereoAudio[]): number {
  let peak = 0;
  for (const { left, right } of stems) {
    for (let i = 0; i < left.length; i++) {
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
  }
  return peak > PEAK_LIMIT ? PEAK_LIMIT / peak : 1;
}

/** 16-bit stereo WAV. */
export function encodeWav(
  { left, right }: StereoAudio,
  gain: number,
): ArrayBuffer {
  const dataBytes = left.length * BYTES_PER_FRAME;
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));

  text(0, 'RIFF');
  view.setUint32(4, HEADER_BYTES - 8 + dataBytes, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, STEM_SAMPLE_RATE, true);
  view.setUint32(28, STEM_SAMPLE_RATE * BYTES_PER_FRAME, true);
  view.setUint16(32, BYTES_PER_FRAME, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataBytes, true);

  const sample = (value: number) =>
    Math.round(Math.max(-1, Math.min(1, value * gain)) * 32767);
  for (let i = 0; i < left.length; i++) {
    const offset = HEADER_BYTES + i * BYTES_PER_FRAME;
    view.setInt16(offset, sample(left[i]), true);
    view.setInt16(offset + 2, sample(right[i]), true);
  }
  return buffer;
}
