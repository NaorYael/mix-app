import { ConversionItem } from './conversion.model';

const WAV_EXTENSION = /\.wav$/i;
const WAV_MIME_TYPES = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/x-pn-wav',
]);

export const UNSUPPORTED_FILE_MESSAGE =
  'Only WAV files are supported. Please select a .wav file.';

export const INVALID_WAV_HEADER_MESSAGE =
  'This file is not a valid WAV audio file.';

export function hasWavExtension(fileName: string): boolean {
  return WAV_EXTENSION.test(fileName);
}

export function hasSupportedWavMimeType(mimeType: string): boolean {
  if (!mimeType) {
    return true;
  }

  return WAV_MIME_TYPES.has(mimeType.toLowerCase());
}

export function isSupportedWavFile(file: File): boolean {
  return hasWavExtension(file.name) && hasSupportedWavMimeType(file.type);
}

export function toMp3Filename(fileName: string): string {
  if (WAV_EXTENSION.test(fileName)) {
    return fileName.replace(WAV_EXTENSION, '.mp3');
  }

  return `${fileName}.mp3`;
}

export function hasWavHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 12) {
    return false;
  }

  const bytes = new Uint8Array(buffer);
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);

  return riff === 'RIFF' && wave === 'WAVE';
}

export async function readWavHeader(file: File): Promise<boolean> {
  const header = await file.slice(0, 12).arrayBuffer();
  return hasWavHeader(header);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createConversionId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createConversionItems(files: File[]): ConversionItem[] {
  return files.map((file) => {
    const supported = isSupportedWavFile(file);

    return {
      id: createConversionId(),
      file,
      originalName: file.name,
      outputName: supported ? toMp3Filename(file.name) : file.name,
      status: supported ? 'pending' : 'failed',
      progress: 0,
      error: supported ? null : UNSUPPORTED_FILE_MESSAGE,
      outputBlob: null,
      size: file.size,
    };
  });
}
