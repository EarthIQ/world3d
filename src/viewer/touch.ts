import { byId } from '../shared/dom.ts';
import type { ExploreControls } from './controls.ts';

// On-screen joystick and up/down buttons for touch devices. Looking around is
// handled by dragging on the canvas itself (see controls.ts).
export function setupTouch(root: HTMLElement, getControls: () => ExploreControls | undefined) {
  const pad = byId('stick');
  const knob = byId('stick-knob');
  let id: number | null = null;

  const move = (x: number, y: number) => {
    const c = getControls();
    if (c) Object.assign(c.stick, { x, y: -y });
    knob.style.transform = `translate(${x * 36}px, ${y * 36}px)`;
  };
  const track = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const r = pad.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
    let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    if (len < 0.12) {
      x = 0;
      y = 0;
    }
    move(x, y);
  };
  pad.addEventListener('pointerdown', (e) => {
    id = e.pointerId;
    pad.setPointerCapture(id);
    track(e);
  });
  pad.addEventListener('pointermove', track);
  pad.addEventListener('lostpointercapture', () => {
    id = null;
    move(0, 0);
  });

  for (const btn of root.querySelectorAll<HTMLElement>('[data-lift]')) {
    const set = (v: number) => {
      const c = getControls();
      if (c) c.stick.lift = v;
    };
    btn.addEventListener('pointerdown', (e) => {
      btn.setPointerCapture(e.pointerId);
      set(Number(btn.dataset.lift));
    });
    btn.addEventListener('lostpointercapture', () => set(0));
  }
}
