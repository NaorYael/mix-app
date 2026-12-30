import { TestBed } from '@angular/core/testing';
import { AudioConverter } from '../audio/audio-converter';
import { WavConverter } from './wav-converter';

function createWavFile(name: string): File {
  return new File(['RIFF____WAVE'], name, { type: 'audio/wav' });
}

describe('WavConverter', () => {
  let convertSpy: (file: File) => Promise<Blob>;

  beforeEach(async () => {
    convertSpy = async () => new Blob(['mp3'], { type: 'audio/mpeg' });

    await TestBed.configureTestingModule({
      imports: [WavConverter],
      providers: [
        {
          provide: AudioConverter,
          useValue: {
            convertWavToMp3: (file: File) => convertSpy(file),
            dispose: () => undefined,
          },
        },
      ],
    }).compileComponents();
  });

  it('shows an empty state before files are selected', async () => {
    const fixture = TestBed.createComponent(WavConverter);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('No files selected');
  });

  it('displays selected files and converts a successful batch', async () => {
    const fixture = TestBed.createComponent(WavConverter);
    const component = fixture.componentInstance;
    component.addFiles(
      createFileList([
        createWavFile('take 1.wav'),
        createWavFile('take 2.wav'),
      ]),
    );
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('take 1.wav');
    expect(fixture.nativeElement.textContent).toContain('take 2.wav');
    expect(fixture.nativeElement.textContent).toContain('Pending');

    await component.convertAll();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toMatch(/Completed/);
    expect(fixture.nativeElement.textContent).toContain('take 1.mp3');
    expect(
      fixture.nativeElement.querySelectorAll('[data-status="completed"]')
        .length,
    ).toBeGreaterThan(0);
  });

  it('keeps converting remaining files when one conversion fails', async () => {
    convertSpy = async (file: File) => {
      if (file.name.includes('bad')) {
        throw new Error('Encoder crashed.');
      }

      return new Blob(['mp3'], { type: 'audio/mpeg' });
    };

    const fixture = TestBed.createComponent(WavConverter);
    const component = fixture.componentInstance;
    component.addFiles(
      createFileList([
        createWavFile('bad take.wav'),
        createWavFile('good take.wav'),
      ]),
    );

    await component.convertAll();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Encoder crashed.');
    expect(fixture.nativeElement.textContent).toContain('Failed');
    expect(fixture.nativeElement.textContent).toContain('Completed');
    expect(fixture.nativeElement.textContent).toContain('good take.mp3');
  });

  it('shows a clear error for unsupported files', async () => {
    const fixture = TestBed.createComponent(WavConverter);
    const component = fixture.componentInstance;
    component.addFiles(
      createFileList([new File(['nope'], 'notes.txt', { type: 'text/plain' })]),
    );
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Failed');
    expect(fixture.nativeElement.textContent).toContain(
      'Only WAV files are supported',
    );
  });
});

function createFileList(files: File[]): FileList {
  const list: Record<number, File> = {};
  files.forEach((file, index) => {
    list[index] = file;
  });

  return {
    ...list,
    length: files.length,
    item: (index: number) => files[index] ?? null,
    [Symbol.iterator]: function* () {
      yield* files;
    },
  } as unknown as FileList;
}
