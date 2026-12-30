import { TestBed } from '@angular/core/testing';
import { FFMPEG_FACTORY, FfmpegClient } from './audio-converter';
import {
  describeFfmpegFailure,
  SET_MIX_CANCELLED_MESSAGE,
  SetMixEngine,
} from './set-mix-engine';

type Listener = (event: { message?: string; progress?: number }) => void;

function createMockFfmpeg(options?: {
  exitCode?: number;
  onExec?: (client: MockClient) => Promise<void>;
}) {
  const listeners: Record<string, Listener[]> = { log: [], progress: [] };
  const client = {
    loaded: false,
    written: [] as string[],
    deleted: [] as string[],
    execArgs: [] as string[],
    terminated: false,
    load: async () => {
      client.loaded = true;
      return true;
    },
    on: (event: string, cb: Listener) => listeners[event].push(cb),
    off: (event: string, cb: Listener) => {
      listeners[event] = listeners[event].filter((l) => l !== cb);
    },
    emitLog: (message: string) =>
      listeners['log'].forEach((l) => l({ message })),
    writeFile: async (path: string) => {
      client.written.push(path);
      return true;
    },
    readFile: async () => new Uint8Array([1, 2, 3]),
    deleteFile: async (path: string) => {
      client.deleted.push(path);
      return true;
    },
    exec: async (args: string[]) => {
      client.execArgs = args;
      await options?.onExec?.(client);
      client.emitLog('size= 10kB time=00:02:30.00 bitrate=320k');
      return options?.exitCode ?? 0;
    },
    terminate: () => {
      client.terminated = true;
      client.loaded = false;
    },
  };
  return client;
}
type MockClient = ReturnType<typeof createMockFfmpeg>;

function track(name: string): File {
  return new File(['audio'], name);
}

describe('SetMixEngine', () => {
  let mock: MockClient;
  let engine: SetMixEngine;

  function setup(client: MockClient) {
    mock = client;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: FFMPEG_FACTORY,
          useValue: () => mock as unknown as FfmpegClient,
        },
      ],
    });
    engine = TestBed.inject(SetMixEngine);
  }

  it('writes every track, runs one crossfade graph, and returns an MP3', async () => {
    setup(createMockFfmpeg());
    const progress: number[] = [];

    const blob = await engine.mixSet(
      [track('a.wav'), track('b.mp3'), track('c.flac')],
      { crossfadeSeconds: 8, curve: 'qsin' },
      (r) => progress.push(r),
      300,
    );

    expect(blob.type).toBe('audio/mpeg');
    expect(mock.written).toEqual([
      'track-0.wav',
      'track-1.mp3',
      'track-2.flac',
    ]);
    expect(mock.execArgs.join(' ')).toContain('acrossfade=d=8');
    expect(progress).toContain(0.5);
    expect(progress[progress.length - 1]).toBe(1);
    expect(mock.deleted).toEqual(
      expect.arrayContaining(['track-0.wav', 'track-2.flac', 'set.mp3']),
    );
  });

  it('rejects unsupported files before loading the engine', async () => {
    setup(createMockFfmpeg());

    await expect(
      engine.mixSet([track('a.wav'), track('notes.txt')], {
        crossfadeSeconds: 8,
        curve: 'tri',
      }),
    ).rejects.toThrow('notes.txt');
    expect(mock.loaded).toBe(false);
  });

  it('reports ffmpeg failures', async () => {
    setup(createMockFfmpeg({ exitCode: 1 }));

    await expect(
      engine.mixSet([track('a.wav'), track('b.wav')], {
        crossfadeSeconds: 8,
        curve: 'tri',
      }),
    ).rejects.toThrow(/Mixing failed/);
  });

  it('cancels a running mix', async () => {
    setup(
      createMockFfmpeg({
        onExec: async () => {
          engine.cancel();
          throw new Error('called FFmpeg.terminate()');
        },
      }),
    );

    await expect(
      engine.mixSet([track('a.wav'), track('b.wav')], {
        crossfadeSeconds: 8,
        curve: 'tri',
      }),
    ).rejects.toThrow(SET_MIX_CANCELLED_MESSAGE);
    expect(mock.terminated).toBe(true);
  });
});

describe('describeFfmpegFailure', () => {
  it('names out-of-memory instead of the summary lines FFmpeg ends with', () => {
    const message = describeFfmpegFailure(
      [
        'Error while filtering: Out of memory',
        'Failed to inject frame into filter network: Out of memory',
        'Error while processing the decoded data for stream #1:0',
        '[libmp3lame @ 0x11bcaa0] 3 frames left in the queue on closing',
        'Conversion failed!',
        'Aborted()',
      ],
      1,
    );
    expect(message).toContain('ran out of memory');
  });

  it('keeps the lines that explain other failures', () => {
    const message = describeFfmpegFailure(
      [
        'Input #0, wav, from track-0.wav:',
        "[AVFilterGraph @ 0x1] No such filter: 'foo'",
        'Error initializing complex filters.',
        'Invalid argument',
        'Conversion failed!',
        'Aborted()',
      ],
      1,
    );
    expect(message).toContain("No such filter: 'foo'");
    expect(message).toContain('Invalid argument');
    expect(message).not.toContain('Aborted');
  });
});
