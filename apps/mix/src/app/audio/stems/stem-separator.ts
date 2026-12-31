import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { AudioConverter } from '../audio-converter';
import {
  STEM_SAMPLE_RATE,
  StemProgress,
  StemResult,
  StemWorkerRequest,
  StemWorkerResponse,
  StereoAudio,
} from './stem.model';

export type StemWorker = Pick<
  Worker,
  'postMessage' | 'terminate' | 'onmessage' | 'onerror'
>;

export const STEM_WORKER_FACTORY = new InjectionToken<() => StemWorker>(
  'STEM_WORKER_FACTORY',
  {
    providedIn: 'root',
    factory: () => () =>
      new Worker(new URL('./stem.worker', import.meta.url), {
        type: 'module',
      }),
  },
);

/** Decodes a file to stereo PCM at STEM_SAMPLE_RATE. Swappable in tests. */
export const STEM_DECODER = new InjectionToken<
  (file: File) => Promise<StereoAudio>
>('STEM_DECODER', { providedIn: 'root', factory: () => decodeStereo });

async function decodeStereo(file: File): Promise<StereoAudio> {
  const context = new OfflineAudioContext(2, 1, STEM_SAMPLE_RATE);
  const buffer = await context.decodeAudioData(await file.arrayBuffer());
  // Copies, because the samples are handed over to the worker.
  return {
    left: buffer.getChannelData(0).slice(),
    right: buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0).slice(),
  };
}

export class StemsCancelledError extends Error {
  constructor() {
    super('Splitting was cancelled.');
  }
}

/**
 * Splits a song into acapella and instrumental MP3s, one song at a time.
 * Provide it together with its own AudioConverter: cancelling stops that converter too.
 */
@Injectable()
export class StemSeparator {
  private readonly createWorker = inject(STEM_WORKER_FACTORY);
  private readonly decode = inject(STEM_DECODER);
  private readonly converter = inject(AudioConverter);
  /** Kept between songs, so the model is only prepared once. */
  private worker: StemWorker | null = null;
  private abort: AbortController | null = null;

  /** Whether the graphics card does the work. Null until the model has been prepared. */
  readonly usesGpu = signal<boolean | null>(null);

  async split(
    file: File,
    onProgress: (progress: StemProgress) => void,
  ): Promise<StemResult> {
    const abort = new AbortController();
    this.abort = abort;
    const cancelled = new Promise<never>((_, reject) =>
      abort.signal.addEventListener('abort', () =>
        reject(new StemsCancelledError()),
      ),
    );
    const report = (progress: StemProgress) => {
      if (!abort.signal.aborted) {
        onProgress(progress);
      }
    };
    try {
      return await Promise.race([
        this.run(file, report, abort.signal),
        cancelled,
      ]);
    } catch (error) {
      // The converter remembers a failed start; a new one lets the next attempt succeed.
      this.converter.dispose();
      throw error;
    }
  }

  cancel(): void {
    this.abort?.abort();
    this.abort = null;
    this.stopWorker();
  }

  dispose(): void {
    this.cancel();
    this.converter.dispose();
  }

  private async run(
    file: File,
    onProgress: (progress: StemProgress) => void,
    signal: AbortSignal,
  ): Promise<StemResult> {
    onProgress({ stage: 'decoding', ratio: 0 });
    let audio: StereoAudio;
    try {
      audio = await this.decode(file);
    } catch {
      throw new Error('This browser could not read the song.');
    }
    signal.throwIfAborted();

    const wavs = await this.separate(audio, onProgress);
    signal.throwIfAborted();

    const encode = async (wav: ArrayBuffer, done: number) => {
      const mp3 = await this.converter.convertWavToMp3(
        new File([wav], 'stem.wav', { type: 'audio/wav' }),
        (ratio) => onProgress({ stage: 'encoding', ratio: (done + ratio) / 2 }),
      );
      signal.throwIfAborted();
      return mp3;
    };
    onProgress({ stage: 'encoding', ratio: 0 });
    return {
      acapella: await encode(wavs.acapella, 0),
      instrumental: await encode(wavs.instrumental, 1),
    };
  }

  private separate(
    audio: StereoAudio,
    onProgress: (progress: StemProgress) => void,
  ): Promise<{ acapella: ArrayBuffer; instrumental: ArrayBuffer }> {
    const worker = (this.worker ??= this.createWorker());
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<StemWorkerResponse>) => {
        switch (data.type) {
          case 'progress':
            return onProgress(data.progress);
          case 'engine':
            return this.usesGpu.set(data.gpu);
          case 'done':
            return resolve(data);
          case 'error':
            // Start clean next time; the failure may have been a lack of memory.
            this.stopWorker();
            return reject(new Error(data.message));
        }
      };
      worker.onerror = () => {
        this.stopWorker();
        reject(new Error('Splitting the song failed unexpectedly.'));
      };

      const request: StemWorkerRequest = {
        ...audio,
        wasmUrl: new URL(
          'ort/ort-wasm-simd-threaded.asyncify.wasm',
          document.baseURI,
        ).href,
      };
      worker.postMessage(request, [audio.left.buffer, audio.right.buffer]);
    });
  }

  private stopWorker(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
