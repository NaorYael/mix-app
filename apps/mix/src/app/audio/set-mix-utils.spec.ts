import {
  buildSetArgs,
  buildSetFilter,
  estimateSetDuration,
  formatDuration,
  isSupportedAudioFile,
  maxCrossfadeFor,
  moveItem,
  parseFfmpegTime,
  toSetFilename,
} from './set-mix-utils';

describe('set-mix-utils', () => {
  it('accepts common audio extensions only', () => {
    expect(isSupportedAudioFile('a.WAV')).toBe(true);
    expect(isSupportedAudioFile('b.mp3')).toBe(true);
    expect(isSupportedAudioFile('c.flac')).toBe(true);
    expect(isSupportedAudioFile('notes.txt')).toBe(false);
  });

  it('chains acrossfade between every pair of tracks', () => {
    const filter = buildSetFilter(3, { crossfadeSeconds: 8, curve: 'qsin' });

    expect(filter).toContain('[0:a]aformat=');
    expect(filter).toContain('[2:a]aformat=');
    expect(filter).toContain('[a0][a1]acrossfade=d=8:c1=qsin:c2=qsin[x1]');
    expect(filter).toContain('[x1][a2]acrossfade=d=8:c1=qsin:c2=qsin[out]');
  });

  it('concatenates when the crossfade is zero', () => {
    const filter = buildSetFilter(2, { crossfadeSeconds: 0, curve: 'tri' });

    expect(filter).toContain('[a0][a1]concat=n=2:v=0:a=1[out]');
    expect(filter).not.toContain('acrossfade');
  });

  it('passes a single track straight through', () => {
    expect(buildSetFilter(1, { crossfadeSeconds: 8, curve: 'tri' })).toMatch(
      /^\[0:a\]aformat=.*\[out\]$/,
    );
  });

  it('builds ffmpeg args with every input and a 320k MP3 output', () => {
    const args = buildSetArgs(
      ['track-0.wav', 'track-1.mp3'],
      { crossfadeSeconds: 5, curve: 'tri' },
      'set.mp3',
    );

    expect(args.slice(0, 4)).toEqual([
      '-i',
      'track-0.wav',
      '-i',
      'track-1.mp3',
    ]);
    expect(args).toContain('-filter_complex');
    expect(args).toContain('libmp3lame');
    expect(args).toContain('320k');
    expect(args[args.length - 1]).toBe('set.mp3');
  });

  it('estimates the set length after overlaps', () => {
    expect(estimateSetDuration([180, 180, 180], 10)).toBe(520);
    expect(estimateSetDuration([180, null], 10)).toBeNull();
  });

  it('caps the crossfade at half the shortest track', () => {
    expect(maxCrossfadeFor([180, 20, null])).toBe(10);
    expect(maxCrossfadeFor([600, 600])).toBe(30);
    expect(maxCrossfadeFor([null])).toBe(30);
  });

  it('reads the time from ffmpeg progress logs', () => {
    expect(
      parseFfmpegTime('size= 1024kB time=00:01:02.50 bitrate=320.0kbits/s'),
    ).toBeCloseTo(62.5);
    expect(parseFfmpegTime('Stream mapping:')).toBeNull();
  });

  it('formats durations', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('--:--');
  });

  it('moves items without mutating the input', () => {
    const items = ['a', 'b', 'c'];
    expect(moveItem(items, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(items).toEqual(['a', 'b', 'c']);
    expect(moveItem(items, 0, 5)).toBe(items);
  });

  it('builds a safe mp3 file name', () => {
    expect(toSetFilename('Friday / night')).toBe('Friday - night.mp3');
    expect(toSetFilename('set.mp3')).toBe('set.mp3');
    expect(toSetFilename('  ')).toBe('my-set.mp3');
  });
});
