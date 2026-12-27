import { FFmpeg } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';

// Turns a browser recording into an MP4 that plays everywhere, with ffmpeg
// compiled to WebAssembly. Nothing is uploaded. This module is only imported
// after a recording, because ffmpeg is a 34 MB download the first time.

interface Mp4Options {
  isH264: boolean;
  seconds: number;
  onProgress: (fraction: number) => void;
  signal: AbortSignal; // stops the work
}

// H.264 pictures are copied as they are, which takes seconds. Anything else
// (VP8 or VP9, mostly from Firefox) has to be encoded again, which takes about as long as the recording.
export async function toMp4(recording: Blob, { isH264, seconds, onProgress, signal }: Mp4Options) {
  const ffmpeg = new FFmpeg();
  let lastLine = '';
  ffmpeg.on('log', ({ message }) => {
    lastLine = message;
  });
  ffmpeg.on('progress', ({ time }) => {
    // time: position in the video, microseconds
    if (time > 0) onProgress(Math.min(1, time / 1e6 / seconds));
  });
  const stop = () => ffmpeg.terminate();
  signal.addEventListener('abort', stop);
  try {
    signal.throwIfAborted();
    await ffmpeg.load({
      coreURL: new URL(coreURL, location.href).href,
      wasmURL: new URL(wasmURL, location.href).href,
    });
    await ffmpeg.writeFile('in', new Uint8Array(await recording.arrayBuffer()));
    const video = isH264
      ? ['-c:v', 'copy']
      : ['-vf', 'fps=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '21', '-pix_fmt', 'yuv420p'];
    const code = await ffmpeg.exec([
      '-i',
      'in',
      ...video,
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-movflags',
      '+faststart',
      'out.mp4',
    ]);
    if (code !== 0) throw new Error(`ffmpeg stopped with code ${code}: ${lastLine}`);
    const data = (await ffmpeg.readFile('out.mp4')) as Uint8Array<ArrayBuffer>;
    return new Blob([data], { type: 'video/mp4' });
  } finally {
    signal.removeEventListener('abort', stop);
    ffmpeg.terminate(); // frees its memory; the browser keeps the download cached
  }
}
