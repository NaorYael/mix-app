import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { AudioConverter } from './audio/audio-converter';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        {
          provide: AudioConverter,
          useValue: {
            convertWavToMp3: async () => new Blob(),
            dispose: () => undefined,
          },
        },
      ],
    }).compileComponents();
  });

  it('should render the converter heading', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('WAV to MP3');
  });

  it('opens the set mixer in its own tab and keeps the converter', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-set-mixer')).toBeNull();

    compiled.querySelector<HTMLButtonElement>('#tab-set')?.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(compiled.querySelector('#panel-set h1')?.textContent).toContain(
      'Set Mixer',
    );
    expect(compiled.querySelector<HTMLElement>('#panel-convert')?.hidden).toBe(
      true,
    );
    expect(compiled.querySelector('app-wav-converter')).not.toBeNull();
  });
});
