import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { AudioConverter } from '../audio/audio-converter';
import { formatFileSize } from '../audio/file-utils';
import { AUDIO_DURATION_PROBE } from '../audio/set-mix-engine';
import {
  formatDuration,
  isSupportedAudioFile,
  toSetFilename,
} from '../audio/set-mix-utils';
import { MODEL_BYTES } from '../audio/stems/stem-model-store';
import {
  StemSeparator,
  StemsCancelledError,
} from '../audio/stems/stem-separator';
import {
  MAX_STEM_SECONDS,
  StemProgress,
  StemStage,
} from '../audio/stems/stem.model';

interface StemDownload {
  title: string;
  fileName: string;
  url: string;
}

const STAGE_LABELS: Record<StemStage, string> = {
  decoding: 'Reading the song…',
  downloading: 'Downloading the model (first time only)…',
  preparing: 'Preparing the model…',
  separating: 'Separating the vocals…',
  encoding: 'Making the MP3s…',
};

@Component({
  selector: 'app-stem-splitter',
  templateUrl: './stem-splitter.html',
  styleUrls: ['../set-mixer/set-mixer.scss', './stem-splitter.scss'],
  // Its own converter, so cancelling here never stops the WAV → MP3 tab.
  providers: [StemSeparator, AudioConverter],
})
export class StemSplitter implements OnDestroy {
  private readonly separator = inject(StemSeparator);
  private readonly probeDuration = inject(AUDIO_DURATION_PROBE);

  protected readonly song = signal<File | null>(null);
  protected readonly duration = signal<number | null>(null);
  protected readonly progress = signal<StemProgress | null>(null);
  protected readonly stems = signal<StemDownload[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly isDragOver = signal(false);

  protected readonly splitting = computed(() => this.progress() !== null);
  protected readonly tooLong = computed(
    () => (this.duration() ?? 0) > MAX_STEM_SECONDS,
  );
  protected readonly canSplit = computed(
    () => !!this.song() && !this.splitting() && !this.tooLong(),
  );
  protected readonly percent = computed(() =>
    Math.round((this.progress()?.ratio ?? 0) * 100),
  );
  protected readonly stageLabel = computed(() => {
    const stage = this.progress()?.stage;
    return stage ? STAGE_LABELS[stage] : '';
  });
  protected readonly slow = computed(
    () => this.splitting() && this.separator.usesGpu() === false,
  );

  protected readonly modelSize = `${Math.round(MODEL_BYTES / 1e6)} MB`;
  protected readonly maxMinutes = MAX_STEM_SECONDS / 60;
  protected readonly formatDuration = formatDuration;
  protected readonly formatFileSize = formatFileSize;

  ngOnDestroy(): void {
    this.separator.dispose();
    this.clearStems();
  }

  protected onFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.chooseSong(input.files);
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
    this.chooseSong(event.dataTransfer?.files);
  }

  chooseSong(fileList: FileList | File[] | null | undefined): void {
    const files = Array.from(fileList ?? []);
    if (files.length === 0 || this.splitting()) {
      return;
    }
    const song = files.find((file) => isSupportedAudioFile(file.name));
    if (!song) {
      this.notice.set(
        'That file is not audio (WAV, MP3, FLAC, M4A, AAC, OGG, OPUS).',
      );
      return;
    }

    this.removeSong();
    this.notice.set(
      files.length > 1 ? `One song at a time: using ${song.name}.` : null,
    );
    this.song.set(song);
    void this.probeDuration(song).then((duration) => {
      if (this.song() === song) {
        this.duration.set(duration);
      }
    });
  }

  removeSong(): void {
    if (this.splitting()) {
      return;
    }
    this.song.set(null);
    this.duration.set(null);
    this.notice.set(null);
    this.error.set(null);
    this.clearStems();
  }

  async split(): Promise<void> {
    const song = this.song();
    if (!song || !this.canSplit()) {
      return;
    }

    this.clearStems();
    this.error.set(null);
    this.progress.set({ stage: 'decoding', ratio: 0 });
    try {
      const result = await this.separator.split(song, (progress) =>
        this.progress.set(progress),
      );
      const name = song.name.replace(/\.[^.]+$/, '');
      const download = (title: string, blob: Blob): StemDownload => ({
        title,
        fileName: toSetFilename(`${name} (${title})`),
        url: URL.createObjectURL(blob),
      });
      this.stems.set([
        download('Acapella', result.acapella),
        download('Instrumental', result.instrumental),
      ]);
    } catch (error) {
      if (!(error instanceof StemsCancelledError)) {
        this.error.set(
          error instanceof Error ? error.message : 'Splitting the song failed.',
        );
      }
    } finally {
      this.progress.set(null);
    }
  }

  protected cancel(): void {
    this.separator.cancel();
  }

  private clearStems(): void {
    for (const stem of this.stems()) {
      URL.revokeObjectURL(stem.url);
    }
    this.stems.set([]);
  }
}
