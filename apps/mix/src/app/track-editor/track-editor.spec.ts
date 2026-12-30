import { TestBed } from '@angular/core/testing';
import { AUDIO_DURATION_PROBE, SetMixEngine } from '../audio/set-mix-engine';
import { TrackEditOptions } from '../audio/track-edit';
import { TrackEditor } from './track-editor';

describe('TrackEditor', () => {
  let calls: { files: string[]; options: TrackEditOptions }[];

  beforeEach(async () => {
    calls = [];
    globalThis.URL.createObjectURL ??= () => 'blob:mock';
    globalThis.URL.revokeObjectURL ??= () => undefined;

    await TestBed.configureTestingModule({
      imports: [TrackEditor],
      providers: [{ provide: AUDIO_DURATION_PROBE, useValue: async () => 110 }],
    })
      .overrideComponent(TrackEditor, {
        set: {
          providers: [
            {
              provide: SetMixEngine,
              useValue: {
                editTracks: async (
                  files: File[],
                  options: TrackEditOptions,
                ) => {
                  calls.push({ files: files.map((f) => f.name), options });
                  return new Blob(['mp3'], { type: 'audio/mpeg' });
                },
                cancel: () => undefined,
                dispose: () => undefined,
              },
            },
          ],
        },
      })
      .compileComponents();
  });

  async function setup(names: string[]) {
    const fixture = TestBed.createComponent(TrackEditor);
    fixture.componentInstance.addFiles(
      names.map((name) => new File(['audio'], name)),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      text: () => fixture.nativeElement.textContent as string,
    };
  }

  it('renders the cut with a reverb tail and offers the result', async () => {
    const { fixture, component, text } = await setup(['one.mp3', 'two.mp3']);
    expect(text()).toContain('Edit length 2:34');

    await component.render();
    fixture.detectChanges();

    expect(calls).toEqual([
      {
        files: ['one.mp3', 'two.mp3'],
        options: {
          cutAt: 44,
          startFrom: 0,
          reverbSeconds: 4,
          reverbAmount: 0.45,
        },
      },
    ]);
    expect(text()).toContain('Your edit is ready: my-edit.mp3');

    component.setCut('0:50');
    fixture.detectChanges();
    expect(text()).not.toContain('Your edit is ready');
  });

  it('swaps the tracks', async () => {
    const { component } = await setup(['one.mp3', 'two.mp3']);
    component.swap();
    await component.render();

    expect(calls[0].files).toEqual(['two.mp3', 'one.mp3']);
  });

  it('refuses times that are not inside the tracks', async () => {
    const { fixture, component, text } = await setup(['one.mp3', 'two.mp3']);

    component.setCut('3:00');
    fixture.detectChanges();
    expect(text()).toContain('Track 1 is only 1:50 long.');

    component.setCut('0:44');
    component.setStart('oops');
    fixture.detectChanges();
    expect(text()).toContain('Enter a time like 0:00.');

    await component.render();
    expect(calls).toHaveLength(0);
  });

  it('takes two tracks at most', async () => {
    const { text } = await setup(['one.mp3', 'two.mp3', 'three.mp3']);

    expect(text()).toContain('An edit uses two tracks');
    expect(text()).not.toContain('three.mp3');
  });
});
