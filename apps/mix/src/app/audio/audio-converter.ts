import { Injectable, InjectionToken, inject } from '@angular/core';
import { FFmpeg } from '@ffmpeg/ffmpeg';
import type {
  LogEvent,
  ProgressEvent as FfmpegProgressEvent,
} from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import {
  INVALID_WAV_HEADER_MESSAGE,
  UNSUPPORTED_FILE_MESSAGE,
  hasWavExtension,
  readWavHeader,
} from './file-utils';

export type FfmpegClient = Pick<
  FFmpeg,
  | 'loaded'
  | 'load'
  | 'on'
  | 'off'
  | 'writeFile'
  | 'readFile'
  | 'deleteFile'
  | 'exec'
  | 'terminate'
>;

export const FFMPEG_FACTORY = new InjectionToken<() => FfmpegClient>(
  'FFMPEG_FACTORY',
  {
    providedIn: 'root',
    factory: () => () => new FFmpeg(),
  },
);

const INPUT_PATH = 'input.wav';
const OUTPUT_PATH = 'output.mp3';
const CONVERT_ARGS = [
  '-i',
  INPUT_PATH,
  '-codec:a',
  'libmp3lame',
  '-b:a',
  '320k',
  OUTPUT_PATH,
];

export type ConversionProgressHandler = (ratio: number) => void;

@Injectable({ providedIn: 'root' })
export class AudioConverter {
  private readonly createFFmpeg = inject(FFMPEG_FACTORY);
  private ffmpeg: FfmpegClient | null = null;
  private loadPromise: Promise<FfmpegClient> | null = null;
  private loadError: Error | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  async convertWavToMp3(
    file: File,
    onProgress?: ConversionProgressHandler,
  ): Promise<Blob> {
    const run = this.queue.then(() => this.convertInternal(file, onProgress));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  dispose(): void {
    this.ffmpeg?.terminate();
    this.ffmpeg = null;
    this.loadPromise = null;
    this.loadError = null;
    this.queue = Promise.resolve();
  }

  private async convertInternal(
    file: File,
    onProgress?: ConversionProgressHandler,
  ): Promise<Blob> {
    if (!hasWavExtension(file.name)) {
      throw new Error(UNSUPPORTED_FILE_MESSAGE);
    }

    const isWav = await readWavHeader(file);
    if (!isWav) {
      throw new Error(INVALID_WAV_HEADER_MESSAGE);
    }

    const ffmpeg = await this.ensureReady();
    const logs: string[] = [];
    const logHandler = ({ message }: LogEvent) => {
      logs.push(message);
    };
    const progressHandler = ({ progress }: FfmpegProgressEvent) => {
      onProgress?.(Math.min(1, Math.max(0, progress)));
    };

    ffmpeg.on('log', logHandler);
    ffmpeg.on('progress', progressHandler);

    try {
      await ffmpeg.writeFile(INPUT_PATH, await fetchFile(file));
      const exitCode = await ffmpeg.exec(CONVERT_ARGS);

      if (exitCode !== 0) {
        throw new Error(this.toConversionError(logs, exitCode));
      }

      const output = await ffmpeg.readFile(OUTPUT_PATH);
      const bytes =
        output instanceof Uint8Array
          ? output
          : new TextEncoder().encode(output);
      onProgress?.(1);

      return new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' });
    } catch (error) {
      throw new Error(this.toErrorMessage(error));
    } finally {
      ffmpeg.off('log', logHandler);
      ffmpeg.off('progress', progressHandler);
      await Promise.allSettled([
        ffmpeg.deleteFile(INPUT_PATH),
        ffmpeg.deleteFile(OUTPUT_PATH),
      ]);
    }
  }

  private async ensureReady(): Promise<FfmpegClient> {
    if (this.ffmpeg?.loaded) {
      return this.ffmpeg;
    }

    if (this.loadError) {
      throw this.loadError;
    }

    if (!this.loadPromise) {
      this.loadPromise = this.loadEngine().catch((error) => {
        this.loadPromise = null;
        this.loadError = new Error(this.toErrorMessage(error));
        throw this.loadError;
      });
    }

    return this.loadPromise;
  }

  private async loadEngine(): Promise<FfmpegClient> {
    const ffmpeg = this.createFFmpeg();
    const assetBase = new URL('ffmpeg/', document.baseURI).href;

    await ffmpeg.load({
      classWorkerURL: new URL('ffmpeg-class-worker.js', assetBase).href,
      coreURL: new URL('ffmpeg-core.js', assetBase).href,
      wasmURL: new URL('ffmpeg-core.wasm', assetBase).href,
    });

    this.ffmpeg = ffmpeg;
    return ffmpeg;
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }

    return String(error);
  }

  private toConversionError(logs: string[], exitCode: number): string {
    const details = logs
      .filter((line) => line.trim().length > 0)
      .slice(-4)
      .join(' ');

    if (details) {
      return `Conversion failed: ${details}`;
    }

    return `Conversion failed (FFmpeg exited with code ${exitCode}).`;
  }
}
