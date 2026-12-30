import {
  buildEditArgs,
  buildEditFilter,
  estimateEditDuration,
  parseTimecode,
} from './track-edit';

const options = {
  cutAt: 44,
  reverbSeconds: 4,
  reverbAmount: 0.45,
  startFrom: 0,
};

describe('parseTimecode', () => {
  it.each([
    ['44', 44],
    ['0:44', 44],
    [' 1:02.5 ', 62.5],
    ['1:02:03', 3723],
  ])('reads %s', (text, seconds) => {
    expect(parseTimecode(text)).toBe(seconds);
  });

  it.each(['', 'abc', '0:75', '1:75:00', '-3', '1:'])(
    'rejects "%s"',
    (text) => {
      expect(parseTimecode(text)).toBeNull();
    },
  );
});

describe('buildEditFilter', () => {
  it('cuts track 1, adds a reverb tail and starts track 2 on the cut', () => {
    const filter = buildEditFilter(options);

    expect(filter).toContain('atrim=end=44,');
    expect(filter).toContain(`adelay=delays=${44 * 44100}S:all=1[second]`);
    expect(filter).toContain('afir=gtype=gn,volume=0.45');
    expect(filter).toContain('amix=inputs=3');
  });

  it.each([{ reverbSeconds: 0 }, { reverbAmount: 0 }])(
    'makes a dry cut with %o',
    (patch) => {
      const filter = buildEditFilter({ ...options, ...patch });

      expect(filter).not.toContain('afir');
      expect(filter).toContain('amix=inputs=2');
    },
  );

  it('keeps the reverb build-up inside a very early cut', () => {
    const filter = buildEditFilter({ ...options, cutAt: 1 });

    expect(filter).toContain('atrim=start=0,asetpts');
    expect(filter).toContain('adelay=delays=0S:all=1[tail]');
  });
});

it('puts both tracks in as inputs, in order', () => {
  const args = buildEditArgs(['a.mp3', 'b.wav'], options, 'out.mp3');

  expect(args.slice(0, 4)).toEqual(['-i', 'a.mp3', '-i', 'b.wav']);
  expect(args[args.length - 1]).toBe('out.mp3');
});

it('estimates the length of the edit', () => {
  expect(estimateEditDuration(110, options)).toBe(154);
  expect(estimateEditDuration(110, { ...options, startFrom: 10 })).toBe(144);
  expect(estimateEditDuration(null, options)).toBeNull();
});
