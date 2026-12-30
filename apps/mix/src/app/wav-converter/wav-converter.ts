import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { AudioConverter } from '../audio/audio-converter';
import { ConversionItem } from '../audio/conversion.model';
import {
  createConversionItems,
  formatFileSize,
  hasWavExtension,
} from '../audio/file-utils';

@Component({
  selector: 'app-wav-converter',
  templateUrl: './wav-converter.html',
  styleUrl: './wav-converter.scss',
})
export class WavConverter implements OnDestroy {
  private readonly audioConverter = inject(AudioConverter);

  protected readonly items = signal<ConversionItem[]>([]);
  protected readonly isDragOver = signal(false);
  protected readonly converting = computed(() =>
    this.items().some((item) => item.status === 'converting'),
  );
  protected readonly pendingCount = computed(
    () =>
      this.items().filter(
        (item) =>
          item.status === 'pending' ||
          (item.status === 'failed' && hasWavExtension(item.originalName)),
      ).length,
  );
  protected readonly completedCount = computed(
    () => this.items().filter((item) => item.status === 'completed').length,
  );
  protected readonly failedCount = computed(
    () => this.items().filter((item) => item.status === 'failed').length,
  );
  protected readonly canConvert = computed(
    () => this.pendingCount() > 0 && !this.converting(),
  );
  protected readonly canDownloadAll = computed(
    () => this.completedCount() > 0 && !this.converting(),
  );
  protected readonly formatFileSize = formatFileSize;

  ngOnDestroy(): void {
    this.audioConverter.dispose();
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

  addFiles(fileList: FileList | null | undefined): void {
    if (!fileList?.length) {
      return;
    }

    const nextItems = createConversionItems(Array.from(fileList));
    this.items.update((current) => [...current, ...nextItems]);
  }

  async convertAll(): Promise<void> {
    if (!this.canConvert()) {
      return;
    }

    const queue = this.items().filter(
      (item) =>
        item.status === 'pending' ||
        (item.status === 'failed' && hasWavExtension(item.originalName)),
    );

    for (const item of queue) {
      await this.convertItem(item.id);
    }
  }

  protected download(item: ConversionItem): void {
    if (!item.outputBlob) {
      return;
    }

    const url = URL.createObjectURL(item.outputBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = item.outputName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  protected async downloadAll(): Promise<void> {
    const completed = this.items().filter(
      (item) => item.status === 'completed' && item.outputBlob,
    );

    for (const item of completed) {
      this.download(item);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  protected clearAll(): void {
    if (this.converting()) {
      return;
    }

    this.items.set([]);
  }

  protected statusLabel(item: ConversionItem): string {
    switch (item.status) {
      case 'pending':
        return 'Pending';
      case 'converting':
        return 'Converting';
      case 'completed':
        return 'Completed';
      case 'failed':
        return 'Failed';
    }
  }

  private async convertItem(id: string): Promise<void> {
    const current = this.items().find((item) => item.id === id);
    if (!current) {
      return;
    }

    this.patchItem(id, {
      status: 'converting',
      progress: 0,
      error: null,
      outputBlob: null,
    });

    try {
      const outputBlob = await this.audioConverter.convertWavToMp3(
        current.file,
        (ratio) => this.patchItem(id, { progress: Math.round(ratio * 100) }),
      );

      this.patchItem(id, {
        status: 'completed',
        progress: 100,
        error: null,
        outputBlob,
      });
    } catch (error) {
      this.patchItem(id, {
        status: 'failed',
        progress: 0,
        error:
          error instanceof Error
            ? error.message
            : 'Conversion failed for this file.',
        outputBlob: null,
      });
    }
  }

  private patchItem(id: string, patch: Partial<ConversionItem>): void {
    this.items.update((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }
}
