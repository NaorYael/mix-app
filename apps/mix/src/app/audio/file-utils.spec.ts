import {
  createConversionItems,
  formatFileSize,
  hasSupportedWavMimeType,
  hasWavExtension,
  hasWavHeader,
  isSupportedWavFile,
  toMp3Filename,
  UNSUPPORTED_FILE_MESSAGE,
} from './file-utils';

function createFile(name: string, type = 'audio/wav', content = 'data'): File {
  return new File([content], name, { type });
}

function createWavHeader(riff = 'RIFF', wave = 'WAVE'): ArrayBuffer {
  const bytes = new Uint8Array(12);
  bytes.set(
    riff.split('').map((char) => char.charCodeAt(0)),
    0,
  );
  bytes.set(
    wave.split('').map((char) => char.charCodeAt(0)),
    8,
  );
  return bytes.buffer;
}

describe('file-utils', () => {
  describe('WAV file validation', () => {
    it('accepts .wav filenames regardless of case', () => {
      expect(hasWavExtension('track.wav')).toBe(true);
      expect(hasWavExtension('track.WAV')).toBe(true);
      expect(hasWavExtension('mix down.Wav')).toBe(true);
    });

    it('rejects non-wav filenames', () => {
      expect(hasWavExtension('track.mp3')).toBe(false);
      expect(hasWavExtension('track.wav.mp3')).toBe(false);
      expect(hasWavExtension('track')).toBe(false);
    });

    it('treats an empty MIME type as allowed when the extension is wav', () => {
      expect(hasSupportedWavMimeType('')).toBe(true);
      expect(isSupportedWavFile(createFile('song.wav', ''))).toBe(true);
    });

    it('rejects unsupported MIME types even with a .wav name', () => {
      expect(isSupportedWavFile(createFile('song.wav', 'audio/mpeg'))).toBe(
        false,
      );
    });

    it('detects a valid RIFF/WAVE header', () => {
      expect(hasWavHeader(createWavHeader())).toBe(true);
      expect(hasWavHeader(createWavHeader('RIFF', 'MP3 '))).toBe(false);
      expect(hasWavHeader(new Uint8Array(4).buffer)).toBe(false);
    });
  });

  describe('filename conversion', () => {
    it('changes only the .wav extension to .mp3', () => {
      expect(toMp3Filename('my-song.wav')).toBe('my-song.mp3');
    });

    it('preserves spaces and special characters', () => {
      expect(toMp3Filename('live set #1 (mix).wav')).toBe(
        'live set #1 (mix).mp3',
      );
      expect(toMp3Filename('naïve café.WAV')).toBe('naïve café.mp3');
    });
  });

  describe('multiple-file handling', () => {
    it('creates one conversion item per selected file', () => {
      const files = [
        createFile('a.wav'),
        createFile('b.wav'),
        createFile('c.wav'),
      ];
      const items = createConversionItems(files);

      expect(items).toHaveLength(3);
      expect(items.map((item) => item.outputName)).toEqual([
        'a.mp3',
        'b.mp3',
        'c.mp3',
      ]);
      expect(items.every((item) => item.status === 'pending')).toBe(true);
    });

    it('marks invalid files as failed without blocking valid files', () => {
      const files = [
        createFile('good.wav'),
        createFile('notes.txt', 'text/plain'),
        createFile('clip.mp3', 'audio/mpeg'),
      ];
      const items = createConversionItems(files);

      expect(items[0].status).toBe('pending');
      expect(items[1].status).toBe('failed');
      expect(items[1].error).toBe(UNSUPPORTED_FILE_MESSAGE);
      expect(items[2].status).toBe('failed');
      expect(items.filter((item) => item.status === 'pending')).toHaveLength(1);
    });
  });

  it('formats file sizes for the file list', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.0 MB');
  });
});
