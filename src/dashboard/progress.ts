import { byId } from '../shared/dom.ts';

const root = byId('progress-overlay');
const bar = byId('progress-bar-fill');
const detail = byId('progress-detail');
const cancelBtn = byId('btn-cancel-build');

// The full-screen progress box used while building or importing a scene.
export const progress = {
  // onCancel is optional; without it there is no Cancel button
  show(onCancel?: () => void) {
    bar.style.width = '0%';
    detail.textContent = '';
    cancelBtn.hidden = !onCancel;
    cancelBtn.onclick = onCancel ?? null;
    root.classList.remove('hidden');
  },
  set(message: string, percent: number) {
    detail.textContent = message;
    bar.style.width = `${percent}%`;
  },
  hide() {
    root.classList.add('hidden');
  },
};
