import { Component, signal } from '@angular/core';
import { RouterModule } from '@angular/router';
import { SetMixer } from './set-mixer/set-mixer';
import { TrackEditor } from './track-editor/track-editor';
import { WavConverter } from './wav-converter/wav-converter';

export type AppTab = 'convert' | 'set' | 'edit';

@Component({
  selector: 'app-root',
  imports: [WavConverter, SetMixer, TrackEditor, RouterModule],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected title = 'mix';
  protected readonly tab = signal<AppTab>('convert');
  /** The set mixer is created on first visit and then kept alive, so switching tabs never loses work. */
  protected readonly setMixerOpened = signal(false);
  protected readonly editorOpened = signal(false);

  selectTab(tab: AppTab): void {
    this.tab.set(tab);
    if (tab === 'set') {
      this.setMixerOpened.set(true);
    }
    if (tab === 'edit') {
      this.editorOpened.set(true);
    }
  }
}
