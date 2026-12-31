import * as ort from 'onnxruntime-web/webgpu';
import {
  RunModel,
  SEGMENT_SAMPLES,
  SPEC_BINS,
  SPEC_FRAMES,
  separateVocals,
} from './separate-vocals';
import { loadModel } from './stem-model-store';
import { encodeWav, sharedGain, subtractVocals } from './stem-wav';
import { StemStage, StemWorkerRequest, StemWorkerResponse } from './stem.model';

interface Engine {
  session: ort.InferenceSession;
  gpu: boolean;
}

let engine: Engine | null = null;

const post = (message: StemWorkerResponse, transfer: Transferable[] = []) =>
  postMessage(message, { transfer });
const progress = (stage: StemStage, ratio: number) =>
  post({ type: 'progress', progress: { stage, ratio } });

addEventListener('message', ({ data }: MessageEvent<StemWorkerRequest>) => {
  split(data).catch((error: unknown) => {
    post({
      type: 'error',
      message:
        error instanceof Error ? error.message : 'Splitting the song failed.',
    });
  });
});

async function split({ left, right, wasmUrl }: StemWorkerRequest) {
  engine ??= await createEngine(wasmUrl);
  const { session, gpu } = engine;
  post({ type: 'engine', gpu });
  progress('separating', 0);

  const song = { left, right };
  const vocals = await separateVocals(song, modelRunner(session), (ratio) =>
    progress('separating', ratio),
  );
  const instrumental = subtractVocals(song, vocals);
  const gain = sharedGain([vocals, instrumental]);
  const wavs = {
    acapella: encodeWav(vocals, gain),
    instrumental: encodeWav(instrumental, gain),
  };
  post({ type: 'done', ...wavs }, [wavs.acapella, wavs.instrumental]);
}

async function createEngine(wasmUrl: string): Promise<Engine> {
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  // More threads need cross-origin isolation headers, which GitHub Pages can't send.
  ort.env.wasm.numThreads = 1;

  const model = await loadModel((ratio) => progress('downloading', ratio));
  progress('preparing', 0);

  const create = (provider: 'webgpu' | 'wasm') =>
    ort.InferenceSession.create(model, {
      executionProviders: [provider],
      graphOptimizationLevel: 'basic',
    });

  if (await hasGpu()) {
    try {
      return { session: await create('webgpu'), gpu: true };
    } catch (error) {
      console.warn('WebGPU failed, using the processor instead.', error);
    }
  }
  return { session: await create('wasm'), gpu: false };
}

async function hasGpu(): Promise<boolean> {
  const { gpu } = navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown> };
  };
  try {
    return !!(await gpu?.requestAdapter());
  } catch {
    return false;
  }
}

function modelRunner(session: ort.InferenceSession): RunModel {
  return async (waveform, spectrum) => {
    const [waveformName, spectrumName] = session.inputNames;
    const outputs = await session.run({
      [waveformName]: new ort.Tensor('float32', waveform, [
        1,
        2,
        SEGMENT_SAMPLES,
      ]),
      [spectrumName]: new ort.Tensor('float32', spectrum, [
        1,
        4,
        SPEC_BINS,
        SPEC_FRAMES,
      ]),
    });
    const tensors = Object.values(outputs);
    const time = tensors.find((tensor) => tensor.dims.length === 4);
    const spectrumOut = tensors.find((tensor) => tensor.dims.length === 5);
    if (!time || !spectrumOut) {
      throw new Error('The model returned an unexpected result.');
    }
    return {
      time: time.data as Float32Array,
      spectrum: spectrumOut.data as Float32Array,
    };
  };
}
