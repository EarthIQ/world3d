import { showToast } from '../shared/toast.js';
import { creditsLayer } from './photo.js';

// Records the 3D view and its sound while the user explores, then hands the
// result to the video dialog. The menus and labels are page elements on top of
// the canvas, so they are not in the video.

const FPS = 30;
const MAX_SECONDS = 5 * 60; // the whole recording is held in memory
const FULL_HD = 1920 * 1080;
const HD = 1280 * 720;      // when it must be encoded again, which is slow

const FORMATS = [
  'video/mp4;codecs="avc1.640028,mp4a.40.2"',
  'video/mp4;codecs="avc1.640028,opus"',
  'video/webm;codecs="h264,opus"',
  'video/webm;codecs="vp9,opus"',
  'video/webm;codecs="vp8,opus"',
  'video/mp4',
  'video/webm',
];
const isH264 = (type) => /avc1|h264/i.test(type);

export class Recorder {
  // onChange(): recording started or stopped
  // onDone({ blob, seconds, isH264 })
  constructor({ onChange, onDone }) {
    this.onChange = onChange;
    this.onDone = onDone;
    this.badge = document.getElementById('rec');
    this.media = null;
  }

  get active() { return this.media !== null; }

  // source: the WebGL canvas; audio: a MediaStream with the scene's sound
  start(source, audio) {
    const mimeType = globalThis.MediaRecorder && FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
    if (!mimeType) {
      showToast('This browser cannot record video', 4000);
      return;
    }
    // Fixed size for the whole video, with the even sides H.264 needs
    const scale = Math.min(1, Math.sqrt((isH264(mimeType) ? FULL_HD : HD) / (source.width * source.height)));
    const even = (n) => Math.max(2, Math.floor((n * scale) / 2) * 2);
    this.canvas = document.createElement('canvas');
    this.canvas.width = even(source.width);
    this.canvas.height = even(source.height);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.credits = creditsLayer(this.canvas.width, this.canvas.height);

    const pictures = this.canvas.captureStream();
    const media = new MediaRecorder(new MediaStream([...pictures.getTracks(), ...audio.getTracks()]), {
      mimeType, videoBitsPerSecond: 12e6, audioBitsPerSecond: 160e3,
    });
    const chunks = [];
    let failed = false;
    media.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    media.onerror = () => { failed = true; }; // the browser stops by itself after this
    media.onstop = () => {
      const seconds = this.seconds;
      for (const track of pictures.getTracks()) track.stop();
      this.media = this.canvas = this.ctx = this.credits = null;
      this.badge.hidden = true;
      this.onChange();
      if (chunks.length && seconds > 0) {
        const type = media.mimeType || mimeType;
        this.onDone({ blob: new Blob(chunks, { type }), seconds, isH264: isH264(type) });
        if (failed) showToast('Recording stopped early because of a browser error', 4000);
      } else {
        showToast('Nothing was recorded', 4000);
      }
    };

    this.media = media;
    this.seconds = 0;
    this.lastDraw = 0;
    this.lastFrame = performance.now();
    this.draw(source);
    media.start(1000);
    this.showTime();
    this.onChange();
  }

  stop() {
    if (this.media && this.media.state !== 'inactive') this.media.stop();
  }

  // Paused time is left out of the video.
  setPaused(paused) {
    if (this.media?.state === 'recording' && paused) this.media.pause();
    else if (this.media?.state === 'paused' && !paused) {
      this.media.resume();
      this.lastFrame = performance.now();
    }
    if (this.media) this.showTime();
  }

  // Call right after each render, before the browser clears the WebGL canvas.
  frame(source) {
    if (this.media?.state !== 'recording') return;
    const now = performance.now();
    this.seconds += (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    if (this.seconds >= MAX_SECONDS) {
      this.stop();
      return;
    }
    if (now - this.lastDraw < 1000 / FPS - 4) return;
    this.lastDraw = now;
    this.draw(source);
    this.showTime();
  }

  // Fill the video frame, cropping if the window changed shape meanwhile.
  draw(source) {
    const { width: w, height: h } = this.canvas;
    const s = Math.max(w / source.width, h / source.height);
    const sw = source.width * s;
    const sh = source.height * s;
    this.ctx.drawImage(source, (w - sw) / 2, (h - sh) / 2, sw, sh);
    this.ctx.drawImage(this.credits, 0, 0);
  }

  showTime() {
    const s = Math.floor(this.seconds);
    const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const text = this.media.state === 'paused' ? `Recording paused ${time}` : `Recording ${time}`;
    if (this.badge.textContent !== text) this.badge.textContent = text;
    this.badge.hidden = false;
  }
}
