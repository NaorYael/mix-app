import { Injectable, InjectionToken, inject } from '@angular/core';
import { detectTempo } from './analysis/beat-detection';
import { detectKey } from './analysis/key-detection';
import { detectStructure } from './analysis/structure-detection';
import { TrackAnalysis } from './set-mix.model';

/** Analysis runs at this rate: enough for beats and pitch, a quarter of the work of 44.1 kHz. */
export const ANALYSIS_SAMPLE_RATE = 22050;

export interface DecodedAudio {
  /** Mono samples at ANALYSIS_SAMPLE_RATE. */
  samples: Float32Array;
  sampleRate: number;
  duration: number;
}

/** Decodes a file to mono PCM for analysis. Swappable in tests. */
export const TRACK_DECODER = new InjectionToken<
  (file: File) => Promise<DecodedAudio>
>('TRACK_DECODER', {
  providedIn: 'root',
  factory: () => decodeWithWebAudio,
});

async function decodeWithWebAudio(file: File): Promise<DecodedAudio> {
  // An offline context resamples to its own rate while decoding, natively and off the main thread.
  const context = new OfflineAudioContext(1, 1, ANALYSIS_SAMPLE_RATE);
  const buffer = await context.decodeAudioData(await file.arrayBuffer());
  const samples = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < channel.length; i++) {
      samples[i] += channel[i] / buffer.numberOfChannels;
    }
  }
  return { samples, sampleRate: buffer.sampleRate, duration: buffer.duration };
}

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Finds each track's length, tempo, beat grid and key, one track at a time. */
@Injectable({ providedIn: 'root' })
export class TrackAnalyzer {
  private readonly decode = inject(TRACK_DECODER);
  private queue: Promise<unknown> = Promise.resolve();

  analyze(file: File): Promise<TrackAnalysis> {
    const run = this.queue.then(() => this.analyzeNow(file));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async analyzeNow(file: File): Promise<TrackAnalysis> {
    let decoded: DecodedAudio;
    try {
      decoded = await this.decode(file);
    } catch {
      throw new Error('This browser could not decode the track for analysis.');
    }

    await nextFrame();
    const tempo = detectTempo(decoded.samples, decoded.sampleRate);
    await nextFrame();
    const key = detectKey(decoded.samples, decoded.sampleRate);
    const structure = tempo
      ? detectStructure(
          decoded.samples,
          decoded.sampleRate,
          tempo.bpm,
          tempo.firstBeat,
        )
      : null;

    return {
      duration: decoded.duration,
      bpm: tempo?.bpm ?? null,
      firstBeat: tempo?.firstBeat ?? null,
      tempoConfidence: tempo?.confidence ?? 0,
      key: key?.name ?? null,
      camelot: key?.camelot ?? null,
      structure,
    };
  }
}
