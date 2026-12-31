import { Component, signal } from '@angular/core';
import { RouterModule } from '@angular/router';
import { SetMixer } from './set-mixer/set-mixer';
import { StemSplitter } from './stems/stem-splitter';
import { TrackEditor } from './track-editor/track-editor';
import { WavConverter } from './wav-converter/wav-converter';

export type AppTab = 'convert' | 'set' | 'edit' | 'stems';

@Component({
  selector: 'app-root',
  imports: [WavConverter, SetMixer, TrackEditor, StemSplitter, RouterModule],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected title = 'mix';
  protected readonly tab = signal<AppTab>('convert');
  /** The set mixer is created on first visit and then kept alive, so switching tabs never loses work. */
  protected readonly setMixerOpened = signal(false);
  protected readonly editorOpened = signal(false);
  protected readonly stemsOpened = signal(false);

  selectTab(tab: AppTab): void {
    this.tab.set(tab);
    if (tab === 'set') {
      this.setMixerOpened.set(true);
    }
    if (tab === 'edit') {
      this.editorOpened.set(true);
    }
    if (tab === 'stems') {
      this.stemsOpened.set(true);
    }
  }
}
