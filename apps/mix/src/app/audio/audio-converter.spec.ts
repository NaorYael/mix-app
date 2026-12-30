import { TestBed } from '@angular/core/testing';
import {
  AudioConverter,
  FFMPEG_FACTORY,
  FfmpegClient,
} from './audio-converter';
import {
  INVALID_WAV_HEADER_MESSAGE,
  UNSUPPORTED_FILE_MESSAGE,
} from './file-utils';

function createWavFile(name: string, validHeader = true): File {
  const bytes = new Uint8Array(24);
  if (validHeader) {
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  }

  return new File([bytes], name, { type: 'audio/wav' });
}

function createMockFfmpeg(options?: { exitCode?: number }): FfmpegClient {
  type ProgressListener = (event: { progress: number; time: number }) => void;
  type LogListener = (event: { type: string; message: string }) => void;

  const progressListeners: ProgressListener[] = [];
  const logListeners: LogListener[] = [];

  const client = {
    loaded: false,
    load: async () => {
      client.loaded = true;
      return true;
    },
    on: (
      event: 'log' | 'progress',
      callback: ProgressListener | LogListener,
    ) => {
      if (event === 'progress') {
        progressListeners.push(callback as ProgressListener);
      } else {
        logListeners.push(callback as LogListener);
      }
    },
    off: (
      event: 'log' | 'progress',
      callback: ProgressListener | LogListener,
    ) => {
      if (event === 'progress') {
        const index = progressListeners.indexOf(callback as ProgressListener);
        if (index >= 0) {
          progressListeners.splice(index, 1);
        }
      } else {
        const index = logListeners.indexOf(callback as LogListener);
        if (index >= 0) {
          logListeners.splice(index, 1);
        }
      }
    },
    writeFile: async () => true,
    readFile: async () => new Uint8Array([1, 2, 3, 4]),
    deleteFile: async () => true,
    exec: async () => {
      progressListeners.forEach((listener) =>
        listener({ progress: 0.5, time: 0 }),
      );
      return options?.exitCode ?? 0;
    },
    terminate: () => {
      client.loaded = false;
    },
  };

  return client as unknown as FfmpegClient;
}

describe('AudioConverter', () => {
  let converter: AudioConverter;
  let mockFfmpeg: FfmpegClient;

  function setup(exitCode = 0): void {
    mockFfmpeg = createMockFfmpeg({ exitCode });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AudioConverter,
        { provide: FFMPEG_FACTORY, useValue: () => mockFfmpeg },
      ],
    });
    converter = TestBed.inject(AudioConverter);
  }

  beforeEach(() => {
    setup();
  });

  afterEach(() => {
    converter.dispose();
  });

  it('converts a valid WAV file and reports progress', async () => {
    const progress: number[] = [];
    const blob = await converter.convertWavToMp3(
      createWavFile('session.wav'),
      (ratio) => progress.push(ratio),
    );

    expect(blob.type).toBe('audio/mpeg');
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([
      1, 2, 3, 4,
    ]);
    expect(progress).toContain(0.5);
    expect(progress[progress.length - 1]).toBe(1);
  });

  it('rejects unsupported filenames before conversion', async () => {
    await expect(
      converter.convertWavToMp3(new File(['nope'], 'song.mp3')),
    ).rejects.toThrow(UNSUPPORTED_FILE_MESSAGE);
  });

  it('rejects files that are not valid WAV audio', async () => {
    await expect(
      converter.convertWavToMp3(createWavFile('broken.wav', false)),
    ).rejects.toThrow(INVALID_WAV_HEADER_MESSAGE);
  });

  it('surfaces FFmpeg conversion failures', async () => {
    setup(1);

    await expect(
      converter.convertWavToMp3(createWavFile('session.wav')),
    ).rejects.toThrow(/Conversion failed/);
  });
});
