import { autoOrder } from './auto-order';
import {
  atempoLatency,
  phraseLength,
  planCrossfadeSet,
  buildDjArgs,
  buildDjFilter,
  normalizeBpm,
  planDjSet,
  suggestSetBpm,
} from './dj-plan';
import { segmentBars } from './analysis/structure-detection';
import { DjMixOptions, TrackAnalysis } from './set-mix.model';

function analysis(
  bpm: number | null,
  camelot: string | null = null,
  duration = 180,
  firstBeat = 0.5,
): TrackAnalysis {
  return {
    duration,
    bpm,
    firstBeat: bpm === null ? null : firstBeat,
    tempoConfidence: bpm === null ? 0 : 0.8,
    key: null,
    camelot,
  };
}

const options: DjMixOptions = {
  setBpm: null,
  bars: 8,
  bassSwap: true,
  maxStretch: 0.08,
  fallbackCrossfadeSeconds: 6,
  curve: 'qsin',
};

const input = (a: TrackAnalysis) => ({ duration: a.duration, analysis: a });

describe('dj tempo helpers', () => {
  it('folds half and double tempos together', () => {
    expect(normalizeBpm(64, 126)).toBe(128);
    expect(normalizeBpm(174, 87)).toBe(87);
    expect(normalizeBpm(124, 126)).toBe(124);
  });

  it('suggests the median tempo', () => {
    expect(
      suggestSetBpm([analysis(124), analysis(64), analysis(130), null]),
    ).toBe(128);
    expect(suggestSetBpm([analysis(null)])).toBeNull();
  });
});

describe('planDjSet', () => {
  it('stretches close tempos to the set BPM and trims onto the beat grid', () => {
    const plan = planDjSet(
      [
        input(analysis(124, '8A', 180, 0.5)),
        input(analysis(128, '9A', 180, 1.2)),
      ],
      { ...options, setBpm: 126 },
    );

    expect(plan.tracks[0].tempo).toBeCloseTo(126 / 124, 4);
    expect(plan.tracks[1].tempo).toBeCloseTo(126 / 128, 4);
    expect(plan.tracks[0].playingBpm).toBeCloseTo(126, 2);

    // First track ends on a bar line of its own grid; second starts on its downbeat.
    const bar = (4 * 60) / 124;
    const barsPlayed = (plan.tracks[0].trimEnd! - 0.5) / bar;
    expect(barsPlayed).toBeCloseTo(Math.round(barsPlayed), 3);
    expect(plan.tracks[0].trimStart).toBe(0);
    expect(plan.tracks[1].trimStart).toBe(1.2);
    expect(plan.tracks[1].trimEnd).toBeNull();

    const t = plan.transitions[0];
    expect(t.kind).toBe('beatmatch');
    expect(t.bars).toBe(8);
    expect(t.overlap).toBeCloseTo((8 * 4 * 60) / 126, 3);
    expect(t.harmonic).toBe(true);
    expect(plan.tracks[0].bassCuts[0][0]).toBeCloseTo(
      plan.tracks[0].playLength! - t.overlap / 2,
      3,
    );
    expect(plan.tracks[1].bassCuts).toEqual([
      [0, expect.closeTo(t.overlap / 2, 3)],
    ]);
  });

  it('falls back to a plain crossfade when tempos are too far apart', () => {
    const plan = planDjSet(
      [input(analysis(124)), input(analysis(124)), input(analysis(90))],
      options,
    );

    expect(plan.transitions[0].kind).toBe('beatmatch');
    expect(plan.transitions[1].kind).toBe('crossfade');
    expect(plan.transitions[1].overlap).toBe(6);
    expect(plan.transitions[1].reason).toContain('too far');
    expect(plan.tracks[2].tempo).toBe(1);
    expect(plan.tracks[1].trimEnd).toBeNull();
  });

  it('shortens the blend to fit short tracks', () => {
    const plan = planDjSet(
      [input(analysis(120, null, 30)), input(analysis(120, null, 30))],
      options,
    );
    // 30s tracks: 8 bars (16s) is too long, 4 bars (8s) fits.
    expect(plan.transitions[0].bars).toBe(4);
  });

  it('cuts without overlap when the fallback crossfade is zero', () => {
    const plan = planDjSet([input(analysis(null)), input(analysis(null))], {
      ...options,
      fallbackCrossfadeSeconds: 0,
    });
    expect(plan.transitions[0].kind).toBe('cut');
    // Back to back on the timeline: the second track starts where the first ends.
    expect(buildDjFilter(plan, 'tri')).toContain(
      `adelay=delays=${180 * 44100}S:all=1[a1]`,
    );
  });

  it('adds up the set length', () => {
    const plan = planDjSet(
      [input(analysis(120, null, 100, 0)), input(analysis(120, null, 100, 0))],
      { ...options, bars: 4 },
    );
    const t = plan.transitions[0];
    expect(plan.totalDuration).toBeCloseTo(
      plan.tracks[0].playLength! + plan.tracks[1].playLength! - t.overlap,
      3,
    );
  });
});

describe('buildDjFilter', () => {
  it('trims, stretches, cuts the bass, fades and places each track on a timeline', () => {
    const plan = planDjSet([input(analysis(124)), input(analysis(128))], {
      ...options,
      setBpm: 126,
    });
    const filter = buildDjFilter(plan, 'qsin');
    const [a, b] = plan.tracks;
    const overlap = plan.transitions[0].overlap;

    expect(filter).toContain('[0:a]asetpts=PTS-STARTPTS,atrim=start=0:end=');
    expect(filter).toContain('asetpts=PTS-STARTPTS,atempo=1.0161');
    expect(filter).toContain("highpass=f=220:p=2:enable='between(t,");
    expect(filter).toContain(
      `afade=t=out:st=${Math.round((a.playLength! - overlap) * 10000) / 10000}:d=${overlap}:curve=qsin`,
    );
    expect(filter).toContain(`afade=t=in:st=0:d=${overlap}:curve=qsin`);

    // B starts where A's fade-out starts, plus atempo's look-ahead.
    const delay = Math.round(
      (a.playLength! - overlap + atempoLatency(b.tempo)) * 44100,
    );
    expect(filter).toContain(`adelay=delays=${delay}S:all=1[a1]`);
    expect(filter).toMatch(
      /\[a0\]\[a1\]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0\[out\]$/,
    );
  });

  it('never chains acrossfade when track lengths are known', () => {
    // Chained acrossfade makes FFmpeg 5.1 hold whole tracks in memory; ten
    // full-length songs crash the browser's 2 GB engine.
    const plan = planDjSet(
      Array.from({ length: 10 }, () => input(analysis(124))),
      options,
    );
    const filter = buildDjFilter(plan, 'qsin');
    expect(filter).not.toContain('acrossfade');
    // Every track but the first (which starts at 0) is delayed to its place.
    expect(filter.match(/adelay=/g)).toHaveLength(9);
  });

  it('delays only stretched tracks for atempo', () => {
    expect(atempoLatency(1)).toBe(0);
    expect(atempoLatency(1.0161)).toBeCloseTo(0.0226, 4);
  });

  it('falls back to chained crossfades when a length is unknown', () => {
    const plan = planDjSet(
      [
        { duration: null, analysis: null },
        { duration: null, analysis: null },
      ],
      options,
    );
    expect(buildDjFilter(plan, 'tri')).toContain('acrossfade=d=6');
  });

  it('plans a plain crossfade set on the timeline', () => {
    const plan = planCrossfadeSet([180, 200, 150], 8);
    expect(plan.totalDuration).toBe(514);
    const filter = buildDjFilter(plan, 'tri');
    expect(filter).not.toContain('atempo');
    expect(filter).toContain(`adelay=delays=${172 * 44100}S:all=1[a1]`);
    expect(filter).toContain(`adelay=delays=${(172 + 192) * 44100}S:all=1[a2]`);
  });

  it('builds full ffmpeg args', () => {
    const plan = planDjSet(
      [input(analysis(124)), input(analysis(124))],
      options,
    );
    const args = buildDjArgs(
      ['track-0.wav', 'track-1.mp3'],
      plan,
      'tri',
      'set.mp3',
    );
    expect(args.slice(0, 4)).toEqual([
      '-i',
      'track-0.wav',
      '-i',
      'track-1.mp3',
    ]);
    expect(args[args.length - 1]).toBe('set.mp3');
  });
});

describe('autoOrder', () => {
  it('starts slow, builds up, and keeps keys compatible', () => {
    const order = autoOrder([
      analysis(128, '9A'),
      analysis(122, '8A'),
      analysis(125, '3B'),
      analysis(125, '8B'),
      null,
    ]);
    expect(order[0]).toBe(1);
    expect([...order.slice(1, 4)].sort()).toEqual([0, 2, 3]);
    expect(order[order.length - 1]).toBe(4);
    // 3B clashes with every other key, so it goes last among the analysed tracks.
    expect(order[3]).toBe(2);
  });

  it('puts tracks without a tempo last, in their original order', () => {
    expect(autoOrder([null, analysis(120), null, analysis(110)])).toEqual([
      3, 1, 0, 2,
    ]);
  });
});

describe('phrase-aware planning', () => {
  /** 120 BPM (2 s bars), first downbeat at 0.5 s, with the given intro/main/outro bars. */
  function structured(
    intro: number,
    main: number,
    outro: number,
    bpm = 120,
  ): TrackAnalysis {
    const energy = [
      ...new Array(intro).fill(0.4),
      ...new Array(main).fill(1),
      ...new Array(outro).fill(0.4),
    ];
    const bar = (4 * 60) / bpm;
    return {
      ...analysis(bpm, '8A', 0.5 + energy.length * bar + 0.5, 0.5),
      structure: segmentBars(energy),
    };
  }

  it('rounds sections to standard phrase lengths', () => {
    expect(phraseLength(4)).toBe(4);
    expect(phraseLength(12)).toBe(8);
    expect(phraseLength(16)).toBe(16);
    expect(phraseLength(64)).toBe(32);
  });

  it('blends over the outro and lands the next drop on the cut', () => {
    const a = structured(8, 48, 16);
    const b = structured(8, 48, 8);
    const plan = planDjSet([input(a), input(b)], options);
    const t = plan.transitions[0];

    // Shortest of A's outro (16) and B's intro (8) → 8 bars.
    expect(t.bars).toBe(8);
    expect(t.phrase).toBe('outro-intro');

    // A plays its main part, then 8 bars into its outro: bar 56 + 8 = 64.
    expect(plan.tracks[0].trimEnd).toBeCloseTo(0.5 + 64 * 2, 3);
    // B starts 8 bars before its drop (bar 8) → bar 0.
    expect(plan.tracks[1].trimStart).toBeCloseTo(0.5, 3);

    // B's drop lands exactly at A's last sample.
    const aEnd = plan.tracks[0].playLength!;
    const bStart = aEnd - t.overlap;
    const drop = bStart + (0.5 + 8 * 2 - plan.tracks[1].trimStart);
    expect(drop).toBeCloseTo(aEnd, 3);
  });

  it('starts the next track inside a long intro so its drop still lands on the cut', () => {
    const plan = planDjSet(
      [input(structured(8, 48, 8)), input(structured(32, 48, 8))],
      options,
    );
    // 8-bar outro vs 32-bar intro → 8 bars, starting 24 bars into B.
    expect(plan.transitions[0].bars).toBe(8);
    expect(plan.tracks[1].trimStart).toBeCloseTo(0.5 + 24 * 2, 3);
  });

  it('falls back to the chosen length for tracks without intro or outro', () => {
    const plan = planDjSet(
      [input(structured(0, 64, 0)), input(structured(0, 64, 0))],
      { ...options, bars: 16 },
    );
    expect(plan.transitions[0].bars).toBe(16);
    expect(plan.transitions[0].phrase).toBeNull();
  });

  it('can be turned off', () => {
    const plan = planDjSet(
      [input(structured(8, 48, 16)), input(structured(8, 48, 8))],
      { ...options, bars: 16, phraseAware: false },
    );
    expect(plan.transitions[0].bars).toBe(16);
    expect(plan.transitions[0].phrase).toBeNull();
    expect(plan.tracks[1].trimStart).toBe(0.5);
  });
});
