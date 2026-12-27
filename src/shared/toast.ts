import { byId } from './dom.ts';

const toast = byId('toast');
let timer: ReturnType<typeof setTimeout> | undefined;

// Brief message at the top of any screen.
export function showToast(text: string, ms = 2600) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => toast.classList.remove('show'), ms);
}
