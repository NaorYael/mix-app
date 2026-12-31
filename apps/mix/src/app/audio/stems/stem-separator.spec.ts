import { TestBed } from '@angular/core/testing';
import { AudioConverter } from '../audio-converter';
import {
  STEM_DECODER,
  STEM_WORKER_FACTORY,
  StemSeparator,
  StemWorker,
  StemsCancelledError,
} from './stem-separator';
import { StemProgress, StemWorkerResponse } from './stem.model';

class FakeWorker implements StemWorker {
  onmessage: Worker['onmessage'] = null;
  onerror: Worker['onerror'] = null;
  requests = 0;
  terminated = false;

  postMessage(): void {
    this.requests++;
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: StemWorkerResponse): void {
    this.onmessage?.call(
      this as unknown as Worker,
      new MessageEvent('message', { data }),
    );
  }
}

describe('StemSeparator', () => {
  let workers: FakeWorker[];
  let converted: File[];
  let separator: StemSeparator;
  const song = new File(['audio'], 'song.mp3');
  const done = (): StemWorkerResponse => ({
    type: 'done',
    acapella: new ArrayBuffer(1),
    instrumental: new ArrayBuffer(2),
  });

  beforeEach(() => {
    workers = [];
    converted = [];
    TestBed.configureTestingModule({
      providers: [
        StemSeparator,
        {
          provide: STEM_WORKER_FACTORY,
          useValue: () => {
            const worker = new FakeWorker();
            workers.push(worker);
            return worker;
          },
        },
        {
          provide: STEM_DECODER,
          useValue: async () => ({
            left: new Float32Array(4),
            right: new Float32Array(4),
          }),
        },
        {
          provide: AudioConverter,
          useValue: {
            convertWavToMp3: async (
              file: File,
              onProgress: (ratio: number) => void,
            ) => {
              converted.push(file);
              onProgress(1);
              return new Blob([new Uint8Array(file.size * 10)]);
            },
            dispose: () => undefined,
          },
        },
      ],
    });
    separator = TestBed.inject(StemSeparator);
  });

  async function start(
    onProgress: (p: StemProgress) => void = () => undefined,
  ) {
    const total = () =>
      workers.reduce((sum, worker) => sum + worker.requests, 0);
    const before = total();
    const result = separator.split(song, onProgress);
    result.catch(() => undefined);
    await vi.waitFor(() => expect(total()).toBe(before + 1));
    return { result, worker: workers[workers.length - 1] };
  }

  it('returns both MP3s, reports each stage and keeps the worker for the next song', async () => {
    const stages: string[] = [];
    const { result, worker } = await start(({ stage, ratio }) =>
      stages.push(`${stage} ${ratio}`),
    );
    worker.reply({ type: 'engine', gpu: true });
    worker.reply({
      type: 'progress',
      progress: { stage: 'separating', ratio: 0.5 },
    });
    worker.reply(done());

    const { acapella, instrumental } = await result;
    expect([acapella.size, instrumental.size]).toEqual([10, 20]);
    expect(separator.usesGpu()).toBe(true);
    expect(stages).toEqual([
      'decoding 0',
      'separating 0.5',
      'encoding 0',
      'encoding 0.5',
      'encoding 1',
    ]);

    const second = await start();
    second.worker.reply(done());
    await second.result;
    expect(workers).toHaveLength(1);
  });

  it('stops the worker on cancel and can start again', async () => {
    const { result, worker } = await start();
    separator.cancel();

    await expect(result).rejects.toBeInstanceOf(StemsCancelledError);
    expect(worker.terminated).toBe(true);
    expect(converted).toHaveLength(0);

    const second = await start();
    second.worker.reply(done());
    await second.result;
    expect(workers).toHaveLength(2);
  });

  it('passes on worker errors and replaces the worker', async () => {
    const { result, worker } = await start();
    worker.reply({ type: 'error', message: 'Could not download the model.' });

    await expect(result).rejects.toThrow('Could not download the model.');
    expect(worker.terminated).toBe(true);
  });
});
