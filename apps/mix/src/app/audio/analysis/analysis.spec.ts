import { detectTempo } from './beat-detection';
import {
  camelotDistance,
  detectKey,
  isHarmonicMatch,
  keyFromChroma,
} from './key-detection';

const SR = 22050;

/** Deterministic noise bursts (drum-like hits) on a steady grid; every 4th hit is louder. */
function clickTrack(
  bpm: number,
  offset: number,
  seconds: number,
): Float32Array {
  const out = new Float32Array(SR * seconds);
  let seed = 1;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  const period = 60 / bpm;
  for (let k = 0, t = offset; t < seconds; k++, t = offset + k * period) {
    const start = Math.round(t * SR);
    const gain = k % 4 === 0 ? 1 : 0.55;
    for (let i = 0; i < 1200 && start + i < out.length; i++) {
      out[start + i] += gain * noise() * Math.exp(-i / 250);
    }
  }
  return out;
}

function tones(frequencies: number[][], seconds: number): Float32Array {
  const out = new Float32Array(SR * seconds);
  const segment = out.length / frequencies.length;
  for (let i = 0; i < out.length; i++) {
    const chord = frequencies[Math.floor(i / segment)];
    for (const f of chord) {
      out[i] += Math.sin((2 * Math.PI * f * i) / SR) / chord.length;
    }
  }
  return out;
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

describe('detectTempo', () => {
  it('finds tempo and downbeat of a 128 BPM track', () => {
    const result = detectTempo(clickTrack(128, 0.3, 60), SR);

    expect(result?.bpm).toBeCloseTo(128, 0);
    expect(Math.abs((result?.bpm ?? 0) - 128)).toBeLessThan(0.1);
    expect(Math.abs((result?.firstBeat ?? 0) - 0.3)).toBeLessThan(0.02);
    expect(result?.confidence).toBeGreaterThan(0.15);
  });

  it('finds an off-grid tempo like 97.5 BPM', () => {
    const result = detectTempo(clickTrack(97.5, 1.1, 60), SR);

    expect(Math.abs((result?.bpm ?? 0) - 97.5)).toBeLessThan(0.1);
    // Downbeat 1.1s; the grid may start at that or a whole bar later/earlier.
    const bar = (4 * 60) / 97.5;
    const offBy = ((result?.firstBeat ?? 0) - 1.1) / bar;
    expect(Math.abs(offBy - Math.round(offBy))).toBeLessThan(0.02);
  });

  it('returns null for silence-length clips', () => {
    expect(detectTempo(new Float32Array(SR * 2), SR)).toBeNull();
  });
});

describe('detectKey', () => {
  it('recognises C major from a I-IV-V progression', () => {
    const signal = tones(
      [
        [hz(60), hz(64), hz(67)],
        [hz(65), hz(69), hz(72)],
        [hz(67), hz(71), hz(74)],
        [hz(60), hz(64), hz(67)],
      ],
      8,
    );
    const key = detectKey(signal, SR);
    expect(key?.name).toBe('C major');
    expect(key?.camelot).toBe('8B');
  });

  it('recognises A minor from an i-iv-v progression', () => {
    const signal = tones(
      [
        [hz(57), hz(60), hz(64)],
        [hz(62), hz(65), hz(69)],
        [hz(64), hz(67), hz(71)],
        [hz(57), hz(60), hz(64)],
        [hz(57), hz(60), hz(64)],
      ],
      10,
    );
    expect(detectKey(signal, SR)?.camelot).toBe('8A');
  });

  it('returns null without pitched content', () => {
    expect(keyFromChroma(new Array(12).fill(0))).toBeNull();
  });
});

describe('camelot', () => {
  it('measures distance around the wheel', () => {
    expect(camelotDistance('8A', '8A')).toBe(0);
    expect(camelotDistance('8A', '9A')).toBe(1);
    expect(camelotDistance('12B', '1B')).toBe(1);
    expect(camelotDistance('8A', '8B')).toBe(1);
    expect(camelotDistance('8A', '3A')).toBe(5);
    expect(isHarmonicMatch('5A', '4A')).toBe(true);
    expect(isHarmonicMatch('5A', '7B')).toBe(false);
  });
});
