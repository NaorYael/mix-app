/** HTDemucs, pinned to one revision so the file can't change underneath the app. */
export const MODEL_URL =
  'https://huggingface.co/timcsy/demucs-web-onnx/resolve/92e33df61cfc9eb820272aaa62d2ef6dcf4d950d/htdemucs_embedded.onnx';
export const MODEL_BYTES = 180534758;
export const MODEL_SHA256 =
  'e5e425c17683f163a472462eb5f5a4ffcd11c31858d57fbd0833b012d8b88077';

const CACHE_NAME = 'mix-stem-model';

/** Reads the model from this device, or downloads it once and keeps it. */
export async function loadModel(
  onDownload: (ratio: number) => void,
): Promise<ArrayBuffer> {
  // Storage can be blocked, for example in a private window. The model is then downloaded every time.
  const cache = await openCache();
  const cached = await cache?.match(MODEL_URL);
  if (cached) {
    const model = await cached.arrayBuffer();
    if (model.byteLength === MODEL_BYTES) {
      return model;
    }
    await cache?.delete(MODEL_URL);
  }

  const model = await download(onDownload);
  if ((await sha256(model)) !== MODEL_SHA256) {
    throw new Error('The model download was damaged. Please try again.');
  }
  await cache?.put(MODEL_URL, new Response(model)).catch(() => undefined);
  return model;
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function download(
  onDownload: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const failed = 'Could not download the model. Check your connection.';
  onDownload(0);
  try {
    const response = await fetch(MODEL_URL);
    if (!response.ok || !response.body) {
      throw new Error(failed);
    }
    const model = new Uint8Array(MODEL_BYTES);
    const reader = response.body.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      model.set(value, received);
      received += value.length;
      onDownload(received / MODEL_BYTES);
    }
    return model.buffer;
  } catch {
    throw new Error(failed);
  }
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
