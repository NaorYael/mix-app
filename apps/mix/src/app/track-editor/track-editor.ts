import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { createConversionId, formatFileSize } from '../audio/file-utils';
import { AUDIO_DURATION_PROBE, SetMixEngine } from '../audio/set-mix-engine';
import { SetMixStatus, SetTrack } from '../audio/set-mix.model';
import {
  formatDuration,
  isSupportedAudioFile,
  toSetFilename,
} from '../audio/set-mix-utils';
import {
  MAX_REVERB_SECONDS,
  TrackEditOptions,
  estimateEditDuration,
  parseTimecode,
} from '../audio/track-edit';

const TRACK_COUNT = 2;
const PREVIEW_LEAD_SECONDS = 5;

@Component({
  selector: 'app-track-editor',
  templateUrl: './track-editor.html',
  styleUrls: ['../set-mixer/set-mixer.scss', './track-editor.scss'],
  // Its own engine, so an edit and a set can render at the same time.
  providers: [SetMixEngine],
})
export class TrackEditor implements OnDestroy {
  private readonly engine = inject(SetMixEngine);
  private readonly probeDuration = inject(AUDIO_DURATION_PROBE);

  protected readonly tracks = signal<SetTrack[]>([]);
  protected readonly cutText = signal('0:44');
  protected readonly startText = signal('0:00');
  protected readonly reverbSeconds = signal(4);
  protected readonly reverbPercent = signal(45);
  protected readonly editName = signal('my-edit');
  protected readonly status = signal<SetMixStatus>('idle');
  protected readonly progress = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly resultUrl = signal<string | null>(null);
  protected readonly isDragOver = signal(false);

  protected readonly rendering = computed(() => this.status() === 'mixing');
  protected readonly full = computed(() => this.tracks().length >= TRACK_COUNT);
  protected readonly cutError = computed(() => {
    const cutAt = parseTimecode(this.cutText());
    if (cutAt === null || cutAt <= 0) {
      return 'Enter a time like 0:44.';
    }
    const duration = this.tracks()[0]?.duration;
    return duration != null && cutAt > duration
      ? `Track 1 is only ${formatDuration(duration)} long.`
      : null;
  });
  protected readonly startError = computed(() => {
    const startFrom = parseTimecode(this.startText());
    if (startFrom === null) {
      return 'Enter a time like 0:00.';
    }
    const duration = this.tracks()[1]?.duration;
    return duration != null && startFrom >= duration
      ? `Track 2 is only ${formatDuration(duration)} long.`
      : null;
  });
  protected readonly options = computed<TrackEditOptions>(() => ({
    cutAt: parseTimecode(this.cutText()) ?? 0,
    startFrom: parseTimecode(this.startText()) ?? 0,
    reverbSeconds: this.reverbSeconds(),
    reverbAmount: this.reverbPercent() / 100,
  }));
  protected readonly editDuration = computed(() =>
    estimateEditDuration(this.tracks()[1]?.duration ?? null, this.options()),
  );
  protected readonly canRender = computed(
    () =>
      this.full() &&
      !this.rendering() &&
      !this.cutError() &&
      !this.startError(),
  );
  protected readonly outputName = computed(() =>
    toSetFilename(this.editName()),
  );

  protected readonly maxReverbSeconds = MAX_REVERB_SECONDS;
  protected readonly formatDuration = formatDuration;
  protected readonly formatFileSize = formatFileSize;

  ngOnDestroy(): void {
    this.engine.dispose();
    this.clearResult();
  }

  protected onFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.addFiles(input.files);
    input.value = '';
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(true);
  }

  protected onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(false);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver.set(false);
    this.addFiles(event.dataTransfer?.files);
  }

  addFiles(fileList: FileList | File[] | null | undefined): void {
    const files = Array.from(fileList ?? []);
    if (files.length === 0 || this.rendering()) {
      return;
    }

    const supported = files.filter((file) => isSupportedAudioFile(file.name));
    const accepted = supported.slice(0, TRACK_COUNT - this.tracks().length);
    this.notice.set(
      supported.length < files.length
        ? 'Skipped files that are not audio (WAV, MP3, FLAC, M4A, AAC, OGG, OPUS).'
        : accepted.length < supported.length
          ? 'An edit uses two tracks. Remove one to add another.'
          : null,
    );

    const added = accepted.map<SetTrack>((file) => ({
      id: createConversionId(),
      file,
      name: file.name,
      size: file.size,
      duration: null,
    }));
    this.tracks.update((current) => [...current, ...added]);
    this.invalidateResult();

    for (const track of added) {
      void this.probeDuration(track.file).then((duration) =>
        this.tracks.update((current) =>
          current.map((t) => (t.id === track.id ? { ...t, duration } : t)),
        ),
      );
    }
  }

  swap(): void {
    if (!this.rendering()) {
      this.tracks.update((current) => [...current].reverse());
      this.invalidateResult();
    }
  }

  remove(id: string): void {
    if (!this.rendering()) {
      this.tracks.update((current) => current.filter((t) => t.id !== id));
      this.notice.set(null);
      this.invalidateResult();
    }
  }

  setCut(value: string): void {
    this.cutText.set(value);
    this.invalidateResult();
  }

  setStart(value: string): void {
    this.startText.set(value);
    this.invalidateResult();
  }

  protected setReverbSeconds(value: string): void {
    this.reverbSeconds.set(Number(value));
    this.invalidateResult();
  }

  protected setReverbPercent(value: string): void {
    this.reverbPercent.set(Number(value));
    this.invalidateResult();
  }

  async render(): Promise<void> {
    if (!this.canRender()) {
      return;
    }

    this.clearResult();
    this.status.set('mixing');
    this.progress.set(0);
    this.error.set(null);

    const [first, second] = this.tracks();
    try {
      const blob = await this.engine.editTracks(
        [first.file, second.file],
        this.options(),
        (ratio) => this.progress.set(Math.round(ratio * 100)),
        second.duration,
      );
      this.resultUrl.set(URL.createObjectURL(blob));
      this.status.set('completed');
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'Rendering the edit failed.',
      );
      this.status.set('failed');
    }
  }

  protected cancel(): void {
    if (this.rendering()) {
      this.engine.cancel();
    }
  }

  protected playCut(player: HTMLAudioElement): void {
    player.currentTime = Math.max(
      0,
      this.options().cutAt - PREVIEW_LEAD_SECONDS,
    );
    void player.play();
  }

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
  }
}
