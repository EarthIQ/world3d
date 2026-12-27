import type { AppHandle } from './viewer/viewer.ts';

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext; // older Safari
    __app: AppHandle; // development only, for tools/inspect/verify.ts
  }
}
