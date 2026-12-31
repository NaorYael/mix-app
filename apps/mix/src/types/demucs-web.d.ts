/** The parts of demucs-web (plain JavaScript, no bundled types) that the stem splitter uses. */
declare module 'demucs-web/processor' {
  /** Complex spectrogram per side, laid out as [bin][frame]. */
  export interface StereoSpectrogram {
    leftReal: Float32Array;
    leftImag: Float32Array;
    rightReal: Float32Array;
    rightImag: Float32Array;
  }

  export function prepareModelInput(
    left: Float32Array,
    right: Float32Array,
  ): { waveform: Float32Array; magSpec: Float32Array };

  export function standaloneIspec(
    spectrogram: StereoSpectrogram,
    length: number,
  ): { left: Float32Array; right: Float32Array };
}
