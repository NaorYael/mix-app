import { Injectable, InjectionToken, inject } from '@angular/core';
import type {
  LogEvent,
  ProgressEvent as FfmpegProgressEvent,
} from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import { FFMPEG_FACTORY, FfmpegClient } from './audio-converter';
import { buildDjArgs, DjSetPlan } from './dj-plan';
import { CrossfadeCurve, SetMixOptions } from './set-mix.model';
import {
  TrackEditOptions,
  buildEditArgs,
  estimateEditDuration,
} from './track-edit';
import {
  UNSUPPORTED_AUDIO_MESSAGE,
  buildSetArgs,
  fileExtension,
  isSupportedAudioFile,
  parseFfmpegTime,
} from './set-mix-utils';

export const SET_MIX_CANCELLED_MESSAGE = 'Mixing was cancelled.';

const OUTPUT_PATH = 'set.mp3';
const DURATION_TIMEOUT_MS = 15000;

export type SetMixProgressHandler = (ratio: number) => void;

/** Reads a track's length in seconds without decoding it all, or null if the browser can't tell. */
export const AUDIO_DURATION_PROBE = new InjectionToken<
  (file: File) => Promise<number | null>
>('AUDIO_DURATION_PROBE', {
  providedIn: 'root',
  factory: () => probeDurationWithAudioElement,
});

function probeDurationWithAudioElement(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    const url = URL.createObjectURL(file);
    const finish = (value: number | null) => {
      clearTimeout(timer);
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), DURATION_TIMEOUT_MS);

    audio.preload = 'metadata';
    audio.onloadedmetadata = () =>
      finish(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}

/**
 * Joins tracks into one continuous MP3 set with crossfades, in the browser.
 * Runs its own FFmpeg instance, separate from the WAV converter's.
 */
@Injectable({ providedIn: 'root' })
export class SetMixEngine {
  private readonly createFFmpeg = inject(FFMPEG_FACTORY);
  private ffmpeg: FfmpegClient | null = null;
  private loadPromise: Promise<FfmpegClient> | null = null;
  private cancelled = false;

  /** Plain crossfades of a fixed length between every track. */
  mixSet(
    files: File[],
    options: SetMixOptions,
    onProgress?: SetMixProgressHandler,
    expectedDuration?: number | null,
  ): Promise<Blob> {
    return this.run(
      files,
      (paths) => buildSetArgs(paths, options, OUTPUT_PATH),
      onProgress,
      expectedDuration,
    );
  }

  /** Beat-matched DJ transitions, following a plan from `planDjSet`. */
  async mixDjSet(
    files: File[],
    plan: DjSetPlan,
    curve: CrossfadeCurve,
    onProgress?: SetMixProgressHandler,
  ): Promise<Blob> {
    if (plan.tracks.length !== files.length) {
      throw new Error('The mix plan does not match the tracks.');
    }
    return this.run(
      files,
      (paths) => buildDjArgs(paths, plan, curve, OUTPUT_PATH),
      onProgress,
      plan.totalDuration,
    );
  }

  /** Cuts the first track with a reverb tail and starts the second one on the cut. */
  async editTracks(
    files: [File, File],
    options: TrackEditOptions,
    onProgress?: SetMixProgressHandler,
    secondDuration: number | null = null,
  ): Promise<Blob> {
    return this.run(
      files,
      (paths) => buildEditArgs(paths, options, OUTPUT_PATH),
      onProgress,
      estimateEditDuration(secondDuration, options),
    );
  }

  private async run(
    files: File[],
    buildArgs: (inputPaths: string[]) => string[],
    onProgress?: SetMixProgressHandler,
    expectedDuration?: number | null,
  ): Promise<Blob> {
    if (files.length === 0) {
      throw new Error('Add at least one track to build a set.');
    }

    const unsupported = files.find((file) => !isSupportedAudioFile(file.name));
    if (unsupported) {
      throw new Error(`${unsupported.name}: ${UNSUPPORTED_AUDIO_MESSAGE}`);
    }

    this.cancelled = false;
    const ffmpeg = await this.ensureReady();
    if (this.cancelled) {
      this.dispose();
      throw new Error(SET_MIX_CANCELLED_MESSAGE);
    }
    const inputPaths = files.map(
      (file, i) => `track-${i}.${fileExtension(file.name)}`,
    );
    const logs: string[] = [];

    const logHandler = ({ message }: LogEvent) => {
      logs.push(message);
      if (logs.length > 50) {
        logs.shift();
      }
      const time = parseFfmpegTime(message);
      if (time !== null && expectedDuration) {
        onProgress?.(Math.min(0.99, time / expectedDuration));
      }
    };
    const progressHandler = ({ progress }: FfmpegProgressEvent) => {
      // FFmpeg's own ratio follows the first input only, so it is a fallback for unknown lengths.
      if (!expectedDuration) {
        onProgress?.(Math.min(0.99, Math.max(0, progress)));
      }
    };

    ffmpeg.on('log', logHandler);
    ffmpeg.on('progress', progressHandler);

    try {
      for (const [i, file] of files.entries()) {
        await ffmpeg.writeFile(inputPaths[i], await fetchFile(file));
      }

      const exitCode = await ffmpeg.exec(buildArgs(inputPaths));
      if (exitCode !== 0) {
        throw new Error(this.toMixError(logs, exitCode));
      }

      const output = await ffmpeg.readFile(OUTPUT_PATH);
      const bytes =
        output instanceof Uint8Array
          ? output
          : new TextEncoder().encode(output);
      onProgress?.(1);

      return new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' });
    } catch (error) {
      if (this.cancelled) {
        throw new Error(SET_MIX_CANCELLED_MESSAGE);
      }
      throw new Error(
        error instanceof Error && error.message ? error.message : String(error),
      );
    } finally {
      if (this.ffmpeg === ffmpeg) {
        ffmpeg.off('log', logHandler);
        ffmpeg.off('progress', progressHandler);
        await Promise.allSettled(
          [...inputPaths, OUTPUT_PATH].map((path) => ffmpeg.deleteFile(path)),
        );
      }
    }
  }

  /** Stops a running mix. The engine is reloaded on the next mix. */
  cancel(): void {
    this.cancelled = true;
    this.dispose();
  }

  dispose(): void {
    this.ffmpeg?.terminate();
    this.ffmpeg = null;
    this.loadPromise = null;
  }

  private ensureReady(): Promise<FfmpegClient> {
    if (this.ffmpeg?.loaded) {
      return Promise.resolve(this.ffmpeg);
    }

    if (!this.loadPromise) {
      this.loadPromise = this.loadEngine().catch((error) => {
        this.loadPromise = null;
        throw error;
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

  private toMixError(logs: string[], exitCode: number): string {
    return describeFfmpegFailure(logs, exitCode);
  }
}

/** FFmpeg's wording for "this line explains the failure", as opposed to its summary lines. */
const FFMPEG_CAUSE =
  /error|invalid|out of memory|cannot|could not|no such|not supported|unsupported|failed to/i;
const FFMPEG_SUMMARY =
  /^(Conversion failed!|Aborted\(\))$|frames left in the queue/;

/**
 * Turns FFmpeg's log into a message that names the cause. Its last lines are
 * often only a summary ("Conversion failed!", "Aborted()"), so the lines that
 * say what went wrong are picked out first.
 */
export function describeFfmpegFailure(
  logs: string[],
  exitCode: number,
): string {
  const lines = logs.map((line) => line.trim()).filter(Boolean);
  if (lines.some((line) => /out of memory/i.test(line))) {
    return 'The browser ran out of memory while mixing. Try fewer or shorter tracks, or split the set into two parts.';
  }
  const causes = [
    ...new Set(
      lines.filter(
        (line) => FFMPEG_CAUSE.test(line) && !FFMPEG_SUMMARY.test(line),
      ),
    ),
  ].slice(-3);
  const details = causes.length
    ? causes
    : lines.filter((line) => !line.includes('time=')).slice(-3);
  return details.length
    ? `Mixing failed: ${details.join(' · ')}`
    : `Mixing failed (FFmpeg exited with code ${exitCode}).`;
}
