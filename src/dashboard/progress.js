const root = document.getElementById('progress-overlay');
const bar = document.getElementById('progress-bar-fill');
const detail = document.getElementById('progress-detail');
const cancelBtn = document.getElementById('btn-cancel-build');

// The full-screen progress box used while building or importing a scene.
export const progress = {
  // onCancel is optional; without it there is no Cancel button
  show(onCancel) {
    bar.style.width = '0%';
    detail.textContent = '';
    cancelBtn.hidden = !onCancel;
    cancelBtn.onclick = onCancel ?? null;
    root.classList.remove('hidden');
  },
  set(message, percent) {
    detail.textContent = message;
    bar.style.width = `${percent}%`;
  },
  hide() {
    root.classList.add('hidden');
  },
};
