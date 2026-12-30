import { barEnergies, segmentBars } from './structure-detection';

const bars = (...runs: [number, number][]) =>
  runs.flatMap(([count, energy]) => new Array(count).fill(energy));

describe('segmentBars', () => {
  it('finds intro, drops, breakdown and outro on 4-bar phrases', () => {
    const structure = segmentBars(
      bars([16, 0.4], [32, 1], [8, 0.35], [16, 0.95], [8, 0.4]),
    );

    expect(structure.barCount).toBe(80);
    expect(structure.introBars).toBe(16);
    expect(structure.outroBars).toBe(8);
    expect(structure.sections).toEqual([
      { kind: 'intro', startBar: 0, endBar: 16 },
      { kind: 'main', startBar: 16, endBar: 48 },
      { kind: 'breakdown', startBar: 48, endBar: 56 },
      { kind: 'main', startBar: 56, endBar: 72 },
      { kind: 'outro', startBar: 72, endBar: 80 },
    ]);
  });

  it('treats a track at full energy throughout as all main', () => {
    const structure = segmentBars(bars([40, 0.9]));
    expect(structure.introBars).toBe(0);
    expect(structure.outroBars).toBe(0);
    expect(structure.sections).toEqual([
      { kind: 'main', startBar: 0, endBar: 40 },
    ]);
  });

  it('ignores a one-bar dip inside a phrase', () => {
    const structure = segmentBars(bars([8, 1], [1, 0.2], [23, 1]));
    expect(structure.sections.map((s) => s.kind)).toEqual(['main']);
  });
});

describe('barEnergies', () => {
  it('measures each bar from the first downbeat', () => {
    const sr = 22050;
    const bpm = 120; // 2 s bars
    const signal = new Float32Array(sr * 9);
    // Bars 0-1 quiet, bars 2-3 loud (first beat at 0.5 s).
    for (let i = 0; i < signal.length; i++) {
      const t = i / sr;
      signal[i] = (t >= 4.5 ? 0.8 : 0.1) * Math.sin(2 * Math.PI * 60 * t);
    }
    const energy = barEnergies(signal, sr, bpm, 0.5);
    expect(energy).toHaveLength(4);
    expect(energy[0]).toBeLessThan(0.3);
    expect(energy[3]).toBeCloseTo(1, 1);
  });
});
