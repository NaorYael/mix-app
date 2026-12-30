const twiddleCache = new Map<
  number,
  { cos: Float64Array; sin: Float64Array }
>();
const windowCache = new Map<number, Float64Array>();

function twiddles(size: number) {
  let cached = twiddleCache.get(size);
  if (!cached) {
    const cos = new Float64Array(size / 2);
    const sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      cos[i] = Math.cos((-2 * Math.PI * i) / size);
      sin[i] = Math.sin((-2 * Math.PI * i) / size);
    }
    cached = { cos, sin };
    twiddleCache.set(size, cached);
  }
  return cached;
}

export function hannWindow(size: number): Float64Array {
  let cached = windowCache.get(size);
  if (!cached) {
    cached = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      cached[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
    }
    windowCache.set(size, cached);
  }
  return cached;
}

/**
 * Magnitude spectrum (bins 0..size/2) of `size` samples of `signal` starting at `offset`,
 * Hann-windowed. `size` must be a power of two. Samples past the end count as silence.
 */
export function magnitudeSpectrum(
  signal: Float32Array,
  offset: number,
  size: number,
  out = new Float64Array(size / 2 + 1),
): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const window = hannWindow(size);

  for (let i = 0; i < size; i++) {
    const index = offset + i;
    re[i] = index < signal.length ? signal[index] * window[i] : 0;
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
    }
  }

  const { cos, sin } = twiddles(size);
  for (let len = 2; len <= size; len <<= 1) {
    const step = size / len;
    const half = len >> 1;
    for (let start = 0; start < size; start += len) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sin[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }

  for (let i = 0; i <= size / 2; i++) {
    out[i] = Math.hypot(re[i], im[i]);
  }
  return out;
}
