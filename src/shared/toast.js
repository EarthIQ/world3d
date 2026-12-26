const toast = document.getElementById('toast');
let timer = 0;

// Brief message at the top of any screen.
export function showToast(text, ms = 2600) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => toast.classList.remove('show'), ms);
}
