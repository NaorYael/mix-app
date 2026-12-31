export const STEM_SAMPLE_RATE = 44100;
/** Splitting holds the whole song in memory several times over, so very long files would crash the tab. */
export const MAX_STEM_SECONDS = 15 * 60;

export type StemStage =
  | 'decoding'
  | 'downloading'
  | 'preparing'
  | 'separating'
  | 'encoding';

export interface StemProgress {
  stage: StemStage;
  /** 0..1 within the stage. */
  ratio: number;
}

export interface StemResult {
  acapella: Blob;
  instrumental: Blob;
}

export interface StereoAudio {
  left: Float32Array;
  right: Float32Array;
}

export interface StemWorkerRequest extends StereoAudio {
  /** Where the ONNX Runtime WebAssembly binary is served. */
  wasmUrl: string;
}

export type StemWorkerResponse =
  | { type: 'progress'; progress: StemProgress }
  | { type: 'engine'; gpu: boolean }
  | { type: 'done'; acapella: ArrayBuffer; instrumental: ArrayBuffer }
  | { type: 'error'; message: string };
