// User preferences, persisted in localStorage and applied live.

const KEY = '3d_valley_settings';
export const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;

const DEFAULTS = {
  quality: IS_TOUCH ? 'medium' : 'high',
  fov: 62,
  sensitivity: 1,
  invertY: false,
  dragLook: false,   // look by dragging instead of capturing the mouse
  volume: 1,
  units: 'metric',
  showMinimap: true,
  showLabels: true,
  showTrees: true,
};

export function readJSON(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage blocked or full
  }
}

export const settings = { ...DEFAULTS, ...readJSON(KEY, {}) };

const listeners = new Set();
export const onSettingsChange = (fn) => listeners.add(fn);

export function setSetting(key, value) {
  settings[key] = value;
  writeJSON(KEY, settings);
  for (const fn of listeners) fn(key, value);
}

// --- unit formatting (the world itself is always metric) ---
const imperial = () => settings.units === 'imperial';

export const fmtHeight = (m) =>
  `${Math.round(imperial() ? m * 3.28084 : m).toLocaleString()} ${imperial() ? 'ft' : 'm'}`;

export const fmtDist = (m) => {
  if (imperial()) {
    const mi = m / 1609.344;
    return mi < 0.2 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(1)} mi`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
};

export const fmtSpeed = (ms) =>
  imperial() ? `${Math.round(ms * 2.23694)} mph` : `${Math.round(ms * 3.6)} km/h`;
