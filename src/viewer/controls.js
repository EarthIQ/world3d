import * as THREE from 'three';
import { settings } from '../shared/settings.js';

const EYE_HEIGHT = 1.7;
const WALK_SPEED = 4;     // m/s
const RUN_SPEED = 14;
const MIN_FLY_SPEED = 5;
const MAX_FLY_SPEED = 1500;
const LOOK_SENSITIVITY = 0.0021;
const TOUCH_LOOK = 2.2;   // a finger covers less distance than a mouse

const MOVE_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyQ', 'KeyC', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

// Fly/walk controls. Mouse look uses pointer lock when available, and falls
// back to click-and-drag when pointer lock is denied or unsupported. On touch
// screens, dragging looks around and touch.js feeds `stick`.
//   Fly:  WASD/arrows along view, Space|E up, C|Q down, Shift boost, scroll = speed
//   Walk: WASD/arrows on the ground at eye height, Shift run
export class ExploreControls {
  constructor(camera, domElement, terrain) {
    this.camera = camera;
    this.dom = domElement;
    this.terrain = terrain;
    this.mode = 'fly';
    this.flySpeed = 120;
    this.yaw = 0;
    this.pitch = 0;
    this.keys = new Set();
    this.stick = { x: 0, y: 0, lift: 0 }; // on-screen joystick, each -1..1
    this.enabled = false;  // false while a menu is open
    this.dragLook = false; // true when pointer lock is unavailable
    this.dragging = false;
    this.flight = null;    // automatic camera move in progress
    this.onModeChange = null;

    camera.rotation.order = 'YXZ';

    // every listener goes away with dispose(), so re-entering a scene never
    // leaves a stale set of controls reacting to the same keys
    this.abort = new AbortController();
    const { signal } = this.abort;

    let lockedAt = 0;
    document.addEventListener('pointerlockchange', () => (lockedAt = performance.now()), { signal });
    domElement.addEventListener('mousemove', (e) => {
      const locked = document.pointerLockElement === domElement;
      if (!locked && !(this.dragLook && this.dragging)) return;
      // the first events after capture can report a huge bogus movement
      if (locked && performance.now() - lockedAt < 120) return;
      this.look(e.movementX, e.movementY);
    }, { signal });
    domElement.addEventListener('mousedown', () => (this.dragging = true), { signal });
    window.addEventListener('mouseup', () => (this.dragging = false), { signal });

    let finger = null;
    domElement.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || finger) return;
      finger = { id: e.pointerId, x: e.clientX, y: e.clientY };
    }, { signal });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerId !== finger?.id) return;
      this.look((e.clientX - finger.x) * TOUCH_LOOK, (e.clientY - finger.y) * TOUCH_LOOK);
      finger.x = e.clientX;
      finger.y = e.clientY;
    }, { signal });
    for (const type of ['pointerup', 'pointercancel']) {
      window.addEventListener(type, (e) => { if (e.pointerId === finger?.id) finger = null; }, { signal });
    }

    window.addEventListener('keydown', (e) => {
      if (!this.active() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyF' && !e.repeat) this.toggleMode();
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      if (MOVE_KEYS.has(e.code)) this.flight = null; // the user takes over
      this.keys.add(e.code);
    }, { signal });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal });
    window.addEventListener('blur', () => this.keys.clear(), { signal });

    domElement.addEventListener('wheel', (e) => this.changeSpeed(e.deltaY < 0), { passive: true, signal });
  }

  dispose() {
    this.abort.abort();
    this.keys.clear();
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.dragging = false;
    }
  }

  active() {
    return this.enabled && (document.pointerLockElement === this.dom || this.dragLook);
  }

  changeSpeed(faster) {
    this.flySpeed *= faster ? 1.18 : 1 / 1.18;
    this.flySpeed = Math.max(MIN_FLY_SPEED, Math.min(MAX_FLY_SPEED, this.flySpeed));
  }

  look(dx, dy) {
    if (!this.enabled) return;
    if (this.flight) return; // let the automatic move finish framing the view
    const k = LOOK_SENSITIVITY * settings.sensitivity;
    this.yaw -= dx * k;
    this.pitch -= dy * k * (settings.invertY ? -1 : 1);
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.pitch));
  }

  toggleMode() {
    this.flight = null;
    this.mode = this.mode === 'fly' ? 'walk' : 'fly';
    this.onModeChange?.(this.mode);
  }

  anglesTo(from, target) {
    const dir = target.clone().sub(from).normalize();
    return {
      yaw: Math.atan2(-dir.x, -dir.z),
      pitch: Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)),
    };
  }

  lookAt(target) {
    Object.assign(this, this.anglesTo(this.camera.position, target));
  }

  // Glide the camera to a position and orientation; any movement key cancels.
  flyTo(pos, { yaw, pitch }) {
    this.mode = 'fly';
    const from = this.camera.position.clone();
    const dist = from.distanceTo(pos);
    // turn the short way round
    const turn = Math.atan2(Math.sin(yaw - this.yaw), Math.cos(yaw - this.yaw));
    this.flight = {
      from, to: pos.clone(), t: 0,
      dur: THREE.MathUtils.clamp(1.2 + dist / 3500, 1.2, 4.5),
      arc: Math.min(dist * 0.12, 900),
      yaw0: this.yaw, turn, pitch0: this.pitch, pitch1: pitch,
    };
  }

  // Finish an automatic move immediately.
  skipFlight() {
    if (this.flight) this.flight.t = 1;
  }

  updateFlight(dt) {
    const m = this.flight;
    m.t = Math.min(1, m.t + dt / m.dur);
    const f = THREE.MathUtils.smootherstep(m.t, 0, 1);
    const p = this.camera.position.lerpVectors(m.from, m.to, f);
    p.y += Math.sin(f * Math.PI) * m.arc;
    p.y = Math.max(p.y, this.terrain.heightAt(p.x, p.z) + 2.5);
    this.yaw = m.yaw0 + m.turn * f;
    this.pitch = m.pitch0 + (m.pitch1 - m.pitch0) * f;
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    if (m.t >= 1) this.flight = null;
  }

  has(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  update(dt) {
    if (this.enabled && this.flight && (this.stick.x || this.stick.y || this.stick.lift)) this.flight = null;
    if (this.flight) {
      this.updateFlight(dt);
      return;
    }
    const cam = this.camera;
    cam.rotation.set(this.pitch, this.yaw, 0);
    if (!this.active()) return;

    const axis = (pos, neg, extra) =>
      THREE.MathUtils.clamp((this.has(...pos) ? 1 : 0) - (this.has(...neg) ? 1 : 0) + extra, -1, 1);
    const fwdInput = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown'], this.stick.y);
    const strafeInput = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft'], this.stick.x);
    const boost = this.has('ShiftLeft', 'ShiftRight');

    const move = new THREE.Vector3();
    if (this.mode === 'fly') {
      const fwd = new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      move.addScaledVector(fwd, fwdInput).addScaledVector(right, strafeInput);
      move.y += axis(['Space', 'KeyE'], ['KeyC', 'KeyQ'], this.stick.lift);
      if (move.lengthSq() > 0) {
        // partial joystick deflection moves slower; keys are always full speed
        move.clampLength(0, 1).multiplyScalar(this.flySpeed * (boost ? 4 : 1) * dt);
        cam.position.add(move);
      }
      const ground = this.terrain.heightAt(cam.position.x, cam.position.z);
      cam.position.y = Math.max(cam.position.y, ground + 2.5);
    } else {
      const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      move.addScaledVector(fwd, fwdInput).addScaledVector(right, strafeInput);
      if (move.lengthSq() > 0) {
        move.clampLength(0, 1).multiplyScalar((boost ? RUN_SPEED : WALK_SPEED) * dt);
        cam.position.add(move);
      }
      const targetY = this.terrain.heightAt(cam.position.x, cam.position.z) + EYE_HEIGHT;
      // Smooth over the 15 m height grid so steps don't feel like stairs.
      cam.position.y += (targetY - cam.position.y) * (1 - Math.exp(-10 * dt));
    }
    this.terrain.clampToBounds(cam.position);
  }
}
