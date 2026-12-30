import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { createConversionId, formatFileSize } from '../audio/file-utils';
import type { SectionKind } from '../audio/analysis/structure-detection';
import { autoOrder } from '../audio/auto-order';
import {
  DjSetPlan,
  planCrossfadeSet,
  planDjSet,
  suggestSetBpm,
} from '../audio/dj-plan';
import {
  CrossfadeCurve,
  SetMixMode,
  SetMixStatus,
  SetTrack,
} from '../audio/set-mix.model';
import { TrackAnalyzer } from '../audio/track-analyzer';
import {
  CROSSFADE_CURVES,
  estimateSetDuration,
  formatDuration,
  isSupportedAudioFile,
  maxCrossfadeFor,
  moveItem,
  toSetFilename,
} from '../audio/set-mix-utils';
import { AUDIO_DURATION_PROBE, SetMixEngine } from '../audio/set-mix-engine';

const SECTION_LABELS: Record<SectionKind, string> = {
  intro: 'Intro',
  main: 'Main',
  breakdown: 'Breakdown',
  outro: 'Outro',
};

interface StructureView {
  sections: { kind: SectionKind; left: number; width: number; label: string }[];
  playLeft: number;
  playWidth: number;
}

@Component({
  selector: 'app-set-mixer',
  templateUrl: './set-mixer.html',
  styleUrls: ['./set-mixer.scss', './set-mixer-dj.scss'],
})
export class SetMixer implements OnDestroy {
  private readonly mixer = inject(SetMixEngine);
  private readonly probeDuration = inject(AUDIO_DURATION_PROBE);
  private readonly analyzer = inject(TrackAnalyzer);

  protected readonly tracks = signal<SetTrack[]>([]);
  protected readonly crossfadeSeconds = signal(8);
  protected readonly curve = signal<CrossfadeCurve>('qsin');
  protected readonly setName = signal('my-set');
  protected readonly status = signal<SetMixStatus>('idle');
  protected readonly progress = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly resultUrl = signal<string | null>(null);
  protected readonly isDragOver = signal(false);
  protected readonly draggedIndex = signal<number | null>(null);

  /** 'dj' beat-matches tracks; 'crossfade' is the plain fixed-length blend. */
  protected readonly mode = signal<SetMixMode>('dj');
  protected readonly bars = signal(8);
  protected readonly bassSwap = signal(true);
  /** Blend over outros/intros so drops land on the cut, instead of the last few bars. */
  protected readonly phraseAware = signal(true);
  /** Tempo chosen by the user; null follows the tracks. */
  protected readonly setBpmOverride = signal<number | null>(null);
  protected readonly barOptions = [4, 8, 16];

  protected readonly mixing = computed(() => this.status() === 'mixing');
  protected readonly maxCrossfade = computed(() =>
    maxCrossfadeFor(this.tracks().map((t) => t.duration)),
  );
  /** The crossfade actually used: the chosen value, capped for short tracks. */
  protected readonly effectiveCrossfade = computed(() =>
    Math.min(this.crossfadeSeconds(), this.maxCrossfade()),
  );
  protected readonly analyzing = computed(() =>
    this.tracks().some((t) => t.analysisState === 'pending'),
  );
  protected readonly suggestedBpm = computed(() =>
    suggestSetBpm(this.tracks().map((t) => t.analysis)),
  );
  protected readonly djPlan = computed<DjSetPlan>(() =>
    planDjSet(
      this.tracks().map((t) => ({
        duration: t.duration,
        analysis: t.analysis,
      })),
      {
        setBpm: this.setBpmOverride(),
        bars: this.bars(),
        bassSwap: this.bassSwap(),
        phraseAware: this.phraseAware(),
        maxStretch: 0.08,
        fallbackCrossfadeSeconds: this.effectiveCrossfade(),
        curve: this.curve(),
      },
    ),
  );
  protected readonly beatmatchedCount = computed(
    () =>
      this.djPlan().transitions.filter((t) => t.kind === 'beatmatch').length,
  );
  protected readonly setDuration = computed(() =>
    this.mode() === 'dj'
      ? this.djPlan().totalDuration
      : estimateSetDuration(
          this.tracks().map((t) => t.duration),
          this.effectiveCrossfade(),
        ),
  );
  protected readonly canMix = computed(
    () =>
      this.tracks().length >= 2 &&
      !this.mixing() &&
      (this.mode() === 'crossfade' || !this.analyzing()),
  );
  /**
   * Track lengths as decoded by the analyzer, if every track has one. With them
   * the plain crossfade uses the same memory-light graph as the DJ mix; the
   * browser's metadata lengths are too rough for that (VBR MP3s).
   */
  private readonly exactDurations = computed(() => {
    const durations = this.tracks().map((t) =>
      t.analysisState === 'done' ? (t.analysis?.duration ?? null) : null,
    );
    return durations.every((d) => d !== null) ? (durations as number[]) : null;
  });
  protected readonly canAutoOrder = computed(
    () =>
      this.tracks().length >= 3 &&
      !this.mixing() &&
      !this.analyzing() &&
      this.tracks().some((t) => t.analysis?.bpm != null),
  );
  protected readonly outputName = computed(() => toSetFilename(this.setName()));

  protected readonly curves = CROSSFADE_CURVES;
  protected readonly formatDuration = formatDuration;
  protected readonly formatFileSize = formatFileSize;

  private resultBlob: Blob | null = null;

  ngOnDestroy(): void {
    this.mixer.dispose();
    this.clearResult();
  }

  protected onFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.addFiles(input.files);
    input.value = '';
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
    if (this.draggedIndex() === null) {
      this.isDragOver.set(true);
    }
  }

  protected onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(false);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(false);
    if (this.draggedIndex() === null) {
      this.addFiles(event.dataTransfer?.files);
    }
  }

  addFiles(fileList: FileList | File[] | null | undefined): void {
    const files = Array.from(fileList ?? []);
    if (files.length === 0 || this.mixing()) {
      return;
    }

    const supported = files.filter((file) => isSupportedAudioFile(file.name));
    const skipped = files.length - supported.length;
    this.notice.set(
      skipped > 0
        ? `Skipped ${skipped} file${skipped === 1 ? '' : 's'} that ${skipped === 1 ? 'is not' : 'are not'} audio (WAV, MP3, FLAC, M4A, AAC, OGG, OPUS).`
        : null,
    );

    const added: SetTrack[] = supported.map((file) => ({
      id: createConversionId(),
      file,
      name: file.name,
      size: file.size,
      duration: null,
      analysis: null,
      analysisState: 'pending',
    }));
    this.tracks.update((current) => [...current, ...added]);
    this.invalidateResult();

    for (const track of added) {
      void this.probeDuration(track.file).then((duration) =>
        this.patchTrack(track.id, { duration }),
      );
      this.analyzer.analyze(track.file).then(
        (analysis) =>
          this.patchTrack(track.id, {
            analysis,
            analysisState: 'done',
            duration: analysis.duration,
          }),
        () => this.patchTrack(track.id, { analysisState: 'failed' }),
      );
    }
  }

  /** Reorders by tempo and key so each transition is as smooth as possible. */
  sortForMixing(): void {
    if (!this.canAutoOrder()) {
      return;
    }
    const current = this.tracks();
    const order = autoOrder(current.map((t) => t.analysis));
    this.tracks.set(order.map((i) => current[i]));
    this.invalidateResult();
  }

  setMode(mode: SetMixMode): void {
    this.mode.set(mode);
    this.invalidateResult();
  }

  protected setBars(value: string): void {
    this.bars.set(Number(value));
    this.invalidateResult();
  }

  protected setBassSwap(on: boolean): void {
    this.bassSwap.set(on);
    this.invalidateResult();
  }

  protected setPhraseAware(on: boolean): void {
    this.phraseAware.set(on);
    this.invalidateResult();
  }

  /**
   * The track's sections and the part that plays in the set, as percentages of
   * its length, for the section map under each track. Null until analysed.
   */
  protected structureView(index: number): StructureView | null {
    const track = this.tracks()[index];
    const a = track?.analysis;
    const s = a?.structure;
    if (!a || !s || !a.bpm || a.firstBeat === null || !a.duration) {
      return null;
    }
    const bar = (4 * 60) / a.bpm;
    const pct = (seconds: number) =>
      Math.max(0, Math.min(100, (seconds / a.duration) * 100));
    const plan = this.mode() === 'dj' ? this.djPlan().tracks[index] : null;
    const playFrom = plan ? plan.trimStart : 0;
    const playTo = plan?.trimEnd ?? a.duration;

    return {
      sections: s.sections.map((section) => ({
        kind: section.kind,
        left: pct(a.firstBeat! + section.startBar * bar),
        width:
          pct(a.firstBeat! + section.endBar * bar) -
          pct(a.firstBeat! + section.startBar * bar),
        label: `${SECTION_LABELS[section.kind]} · ${section.endBar - section.startBar} bars`,
      })),
      playLeft: pct(playFrom),
      playWidth: pct(playTo) - pct(playFrom),
    };
  }

  protected setSetBpm(value: string): void {
    const bpm = Number(value);
    this.setBpmOverride.set(
      value.trim() && bpm >= 40 && bpm <= 240 ? bpm : null,
    );
    this.invalidateResult();
  }

  /** Tempo change applied to a track in DJ mode, e.g. "+1.2%", or null if none. */
  protected stretchLabel(index: number): string | null {
    const tempo = this.djPlan().tracks[index]?.tempo ?? 1;
    if (Math.abs(tempo - 1) < 0.0005) {
      return null;
    }
    const percent = (tempo - 1) * 100;
    return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`;
  }

  move(from: number, to: number): void {
    if (this.mixing()) {
      return;
    }
    const next = moveItem(this.tracks(), from, to);
    if (next !== this.tracks()) {
      this.tracks.set(next);
      this.invalidateResult();
    }
  }

  remove(id: string): void {
    if (this.mixing()) {
      return;
    }
    this.tracks.update((current) => current.filter((t) => t.id !== id));
    this.invalidateResult();
  }

  protected clearAll(): void {
    if (this.mixing()) {
      return;
    }
    this.tracks.set([]);
    this.notice.set(null);
    this.invalidateResult();
  }

  protected onRowDragStart(index: number, event: DragEvent): void {
    this.draggedIndex.set(index);
    event.dataTransfer?.setData('text/plain', String(index));
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  protected onRowDragOver(event: DragEvent): void {
    if (this.draggedIndex() !== null) {
      event.preventDefault();
    }
  }

  protected onRowDrop(index: number, event: DragEvent): void {
    const from = this.draggedIndex();
    if (from === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.draggedIndex.set(null);
    this.move(from, index);
  }

  protected onRowDragEnd(): void {
    this.draggedIndex.set(null);
  }

  protected setCrossfade(value: string): void {
    this.crossfadeSeconds.set(Math.max(0, Number(value) || 0));
    this.invalidateResult();
  }

  protected setCurve(value: string): void {
    this.curve.set(value as CrossfadeCurve);
    this.invalidateResult();
  }

  async mix(): Promise<void> {
    if (!this.canMix()) {
      return;
    }

    this.clearResult();
    this.status.set('mixing');
    this.progress.set(0);
    this.error.set(null);

    const files = this.tracks().map((t) => t.file);
    const onProgress = (ratio: number) =>
      this.progress.set(Math.round(ratio * 100));

    try {
      const blob =
        this.mode() === 'dj'
          ? await this.mixer.mixDjSet(
              files,
              this.djPlan(),
              this.curve(),
              onProgress,
            )
          : this.exactDurations()
            ? await this.mixer.mixDjSet(
                files,
                planCrossfadeSet(
                  this.exactDurations() as number[],
                  this.effectiveCrossfade(),
                ),
                this.curve(),
                onProgress,
              )
            : await this.mixer.mixSet(
                files,
                {
                  crossfadeSeconds: this.effectiveCrossfade(),
                  curve: this.curve(),
                },
                onProgress,
                this.setDuration(),
              );
      this.resultBlob = blob;
      this.resultUrl.set(URL.createObjectURL(blob));
      this.progress.set(100);
      this.status.set('completed');
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'Mixing the set failed.',
      );
      this.status.set('failed');
    }
  }

  protected cancel(): void {
    if (this.mixing()) {
      this.mixer.cancel();
    }
  }

  protected download(): void {
    const url = this.resultUrl();
    if (!url || !this.resultBlob) {
      return;
    }

    const link = document.createElement('a');
    link.href = url;
    link.download = this.outputName();
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  /** Drops an earlier result when the tracks or settings change, so the player never shows a stale set. */
  private invalidateResult(): void {
    if (this.status() === 'completed' || this.status() === 'failed') {
      this.clearResult();
      this.status.set('idle');
      this.error.set(null);
    }
  }

  private clearResult(): void {
    const url = this.resultUrl();
    if (url) {
      URL.revokeObjectURL(url);
    }
    this.resultUrl.set(null);
    this.resultBlob = null;
  }

  private patchTrack(id: string, patch: Partial<SetTrack>): void {
    this.tracks.update((current) =>
      current.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    );
  }
}
