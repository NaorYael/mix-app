import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AUDIO_DURATION_PROBE } from '../audio/set-mix-engine';
import {
  StemSeparator,
  StemsCancelledError,
} from '../audio/stems/stem-separator';
import { StemProgress, StemResult } from '../audio/stems/stem.model';
import { StemSplitter } from './stem-splitter';

describe('StemSplitter', () => {
  let duration: number;
  let calls: string[];
  let report: (progress: StemProgress) => void;
  let resolve: (result: StemResult) => void;
  let reject: (error: Error) => void;
  const usesGpu = signal<boolean | null>(null);

  beforeEach(async () => {
    duration = 165;
    calls = [];
    usesGpu.set(null);
    globalThis.URL.createObjectURL ??= () => 'blob:mock';
    globalThis.URL.revokeObjectURL ??= () => undefined;

    await TestBed.configureTestingModule({
      imports: [StemSplitter],
      providers: [
        { provide: AUDIO_DURATION_PROBE, useValue: async () => duration },
      ],
    })
      .overrideComponent(StemSplitter, {
        set: {
          providers: [
            {
              provide: StemSeparator,
              useValue: {
                usesGpu,
                split: (file: File, onProgress: typeof report) => {
                  calls.push(file.name);
                  report = onProgress;
                  return new Promise<StemResult>((res, rej) => {
                    resolve = res;
                    reject = rej;
                  });
                },
                cancel: () => reject(new StemsCancelledError()),
                dispose: () => undefined,
              },
            },
          ],
        },
      })
      .compileComponents();
  });

  async function setup(name = 'My song.mp3') {
    const fixture = TestBed.createComponent(StemSplitter);
    const element = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    fixture.componentInstance.chooseSong([new File(['audio'], name)]);
    await settle();
    const click = async (label: string) => {
      Array.from(element.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === label)
        ?.click();
      await settle();
    };
    return { element, settle, click, text: () => element.textContent ?? '' };
  }

  it('shows progress, then a preview and download for each stem', async () => {
    const { element, settle, click, text } = await setup();
    await click('Split song');
    report({ stage: 'separating', ratio: 0.42 });
    usesGpu.set(false);
    await settle();
    expect(text()).toContain('Separating the vocals…');
    expect(text()).toContain('42%');
    expect(text()).toContain("can't use the graphics card");

    resolve({ acapella: new Blob(['a']), instrumental: new Blob(['i']) });
    await settle();

    expect(element.querySelectorAll('audio')).toHaveLength(2);
    expect(
      Array.from(element.querySelectorAll('a'), (link) => link.download),
    ).toEqual(['My song (Acapella).mp3', 'My song (Instrumental).mp3']);
    expect(text()).not.toContain('Separating');
  });

  it('returns to the start after cancelling, without an error', async () => {
    const { element, click, text } = await setup();
    await click('Split song');
    await click('Cancel');

    expect(text()).toContain('Split song');
    expect(element.querySelector('[role=alert]')).toBeNull();
  });

  it('shows why a split failed', async () => {
    const { settle, click, text } = await setup();
    await click('Split song');
    reject(new Error('Could not download the model.'));
    await settle();

    expect(text()).toContain('Could not download the model.');
    expect(text()).toContain('Split song');
  });

  it('refuses songs that are too long and files that are not audio', async () => {
    duration = 3600;
    const long = await setup();
    expect(long.text()).toContain('longer than 15 minutes');
    await long.click('Split song');
    expect(calls).toHaveLength(0);

    const text = await setup('notes.txt');
    expect(text.text()).toContain('not audio');
  });
});
