import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022' },
  // ffmpeg starts its own worker, which must stay a separate module file
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
});
