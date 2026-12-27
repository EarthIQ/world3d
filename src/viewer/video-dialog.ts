import { byId } from '../shared/dom.ts';
import { downloadFile } from '../shared/download-file.ts';
import type { Recording } from './recorder.ts';

// Shown after a recording: converts it to MP4, then offers a preview and a
// download. If converting fails or is too slow, the original can be saved.
export class VideoDialog {
  el = byId<HTMLDialogElement>('video-dialog');
  saved = true;
  name = '';
  file: { blob: Blob; name: string } | null = null;
  abort: AbortController | null = null;

  constructor() {
    byId('video-save').addEventListener('click', () => {
      if (!this.file) return;
      downloadFile(this.file.blob, this.file.name);
      this.saved = true;
    });
    byId('video-close').addEventListener('click', () => {
      if (this.saved || confirm('Discard this video without saving it?')) this.close();
    });
    this.el.addEventListener('cancel', (e) => {
      // Esc
      e.preventDefault();
      byId('video-close').click();
    });
    // The 3D view listens for keys on the window
    this.el.addEventListener('keydown', (e) => e.stopPropagation());
  }

  get isOpen() {
    return this.el.open;
  }

  async open({ blob, seconds, isH264 }: Recording, title: string) {
    const abort = new AbortController();
    this.abort = abort;
    this.name = `${title.replace(/[^\p{L}\p{N}]+/gu, '_')}_${Date.now()}`;
    this.saved = false;
    this.offer(blob);
    const status = byId('video-status');
    const bar = byId<HTMLProgressElement>('video-progress');
    bar.hidden = false;
    bar.removeAttribute('value'); // busy, amount unknown
    status.textContent = isH264
      ? 'Making your MP4…'
      : 'Making your MP4. This browser records in another format, so it takes about as long as the recording did. You can save the original now instead.';
    this.el.showModal();

    try {
      const { toMp4 } = await import('../shared/mp4.ts');
      const mp4 = await toMp4(blob, {
        isH264,
        seconds,
        signal: abort.signal,
        onProgress: (f) => {
          bar.value = f;
        },
      });
      if (abort.signal.aborted) return;
      this.saved = false;
      this.offer(mp4);
      status.textContent = 'Your video is ready.';
    } catch (err) {
      if (abort.signal.aborted) return;
      console.warn('MP4 conversion failed:', err);
      status.textContent = 'Could not make an MP4, but you can still save the original recording.';
    }
    bar.hidden = true;
  }

  offer(blob: Blob) {
    const ext = blob.type.startsWith('video/mp4') ? 'mp4' : 'webm';
    this.file = { blob, name: `${this.name}.${ext}` };
    const player = byId<HTMLVideoElement>('video-preview');
    if (player.src) URL.revokeObjectURL(player.src);
    player.src = URL.createObjectURL(blob);
    const size = `${(blob.size / 1e6).toFixed(1)} MB`;
    byId('video-save').textContent = `Save ${ext === 'mp4' ? 'MP4' : 'original'} (${size})`;
  }

  close() {
    this.abort?.abort();
    this.saved = true;
    const player = byId<HTMLVideoElement>('video-preview');
    URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    player.load();
    this.file = null;
    this.el.close();
  }
}
