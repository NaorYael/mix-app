import { TestBed } from '@angular/core/testing';
import { DjSetPlan } from '../audio/dj-plan';
import { AUDIO_DURATION_PROBE, SetMixEngine } from '../audio/set-mix-engine';
import { SetMixOptions, TrackAnalysis } from '../audio/set-mix.model';
import { TrackAnalyzer } from '../audio/track-analyzer';
import { SetMixer } from './set-mixer';

function track(name: string): File {
  return new File(['audio'], name);
}

/** Test files carry their analysis in the name: "title-124-8A.wav". No tempo in the name = no beat. */
function fakeAnalysis(file: File): TrackAnalysis {
  const match = /-(\d+)-(\d+[AB])\./.exec(file.name);
  return {
    duration: 180,
    bpm: match ? Number(match[1]) : null,
    firstBeat: match ? 0.5 : null,
    tempoConfidence: match ? 0.9 : 0,
    key: null,
    camelot: match ? match[2] : null,
  };
}

describe('SetMixer', () => {
  let crossfadeCalls: { files: File[]; options: SetMixOptions }[];
  let djCalls: { files: File[]; plan: DjSetPlan }[];

  beforeEach(async () => {
    crossfadeCalls = [];
    djCalls = [];
    globalThis.URL.createObjectURL ??= () => 'blob:mock';
    globalThis.URL.revokeObjectURL ??= () => undefined;

    await TestBed.configureTestingModule({
      imports: [SetMixer],
      providers: [
        { provide: AUDIO_DURATION_PROBE, useValue: async () => 180 },
        {
          provide: TrackAnalyzer,
          useValue: { analyze: async (file: File) => fakeAnalysis(file) },
        },
        {
          provide: SetMixEngine,
          useValue: {
            mixSet: async (files: File[], options: SetMixOptions) => {
              crossfadeCalls.push({ files, options });
              return new Blob(['mp3'], { type: 'audio/mpeg' });
            },
            mixDjSet: async (files: File[], plan: DjSetPlan) => {
              djCalls.push({ files, plan });
              return new Blob(['mp3'], { type: 'audio/mpeg' });
            },
            cancel: () => undefined,
            dispose: () => undefined,
          },
        },
      ],
    }).compileComponents();
  });

  async function setup(names: string[]) {
    const fixture = TestBed.createComponent(SetMixer);
    fixture.componentInstance.addFiles(names.map(track));
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance };
  }

  it('shows an empty state', async () => {
    const fixture = TestBed.createComponent(SetMixer);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('No tracks yet');
  });

  it('lists tracks with tempo and key, and skips non-audio files', async () => {
    const { fixture } = await setup([
      'intro-124-8A.wav',
      'peak-128-9A.mp3',
      'cover.jpg',
    ]);

    const text = (fixture.nativeElement.textContent as string).replace(
      /\s+/g,
      ' ',
    );
    expect(text).toContain('intro-124-8A.wav');
    expect(text).not.toContain('cover.jpg');
    expect(text).toContain('Skipped 1 file');
    expect(text).toContain('3:00');
    expect(text).toContain('124.0 BPM');
    expect(text).toContain('9A');
    expect(text).toContain('1/1 beat-matched at 126 BPM');
    expect(text).toContain('8 bars beat-matched');
    expect(text).toContain('keys match');
  });

  it('mixes a beat-matched DJ set in the chosen order', async () => {
    const { fixture, component } = await setup([
      'one-124-8A.wav',
      'two-126-8A.wav',
      'three-128-9A.wav',
    ]);

    component.move(2, 0);
    await component.mix();
    fixture.detectChanges();

    expect(djCalls[0].files.map((f) => f.name)).toEqual([
      'three-128-9A.wav',
      'one-124-8A.wav',
      'two-126-8A.wav',
    ]);
    expect(djCalls[0].plan.setBpm).toBe(126);
    expect(djCalls[0].plan.transitions.map((t) => t.kind)).toEqual([
      'beatmatch',
      'beatmatch',
    ]);
    expect(crossfadeCalls).toHaveLength(0);
    expect(fixture.nativeElement.textContent).toContain(
      'Your set is ready: my-set.mp3',
    );
  });

  it('explains transitions that cannot be beat-matched', async () => {
    const { fixture } = await setup(['house-124-8A.wav', 'ballad-80-8A.wav']);

    expect(fixture.nativeElement.textContent).toContain('8s crossfade');
    expect(fixture.nativeElement.textContent).toContain('too far');
  });

  it('auto-orders by tempo and key', async () => {
    const { component } = await setup([
      'fast-130-9A.wav',
      'slow-120-8A.wav',
      'mid-125-8A.wav',
    ]);

    component.sortForMixing();
    await component.mix();

    expect(djCalls[0].files.map((f) => f.name)).toEqual([
      'slow-120-8A.wav',
      'mid-125-8A.wav',
      'fast-130-9A.wav',
    ]);
  });

  it('still offers the plain crossfade', async () => {
    const { component } = await setup(['one.wav', 'two.wav']);

    component.setMode('crossfade');
    await component.mix();

    // With decoded lengths known, it runs on the memory-light timeline graph.
    const plan = djCalls[0].plan;
    expect(plan.setBpm).toBeNull();
    expect(plan.tracks.map((t) => t.tempo)).toEqual([1, 1]);
    expect(plan.transitions).toEqual([
      expect.objectContaining({ kind: 'crossfade', overlap: 8 }),
    ]);
    expect(plan.totalDuration).toBe(352);
    expect(crossfadeCalls).toHaveLength(0);
  });

  it('uses the chained crossfade while lengths are still unknown', async () => {
    const fixture = TestBed.createComponent(SetMixer);
    const component = fixture.componentInstance;
    TestBed.inject(TrackAnalyzer).analyze = () => new Promise(() => undefined);
    component.addFiles([track('one.wav'), track('two.wav')]);
    component.setMode('crossfade');
    await component.mix();

    expect(crossfadeCalls[0].options).toEqual({
      crossfadeSeconds: 8,
      curve: 'qsin',
    });
  });

  it('needs at least two tracks to mix', async () => {
    const { component } = await setup(['solo.wav']);
    await component.mix();

    expect(djCalls).toHaveLength(0);
    expect(crossfadeCalls).toHaveLength(0);
  });
});
