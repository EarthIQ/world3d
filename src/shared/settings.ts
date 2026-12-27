// User preferences, persisted in localStorage and applied live.

const KEY = '3d_valley_settings';
export const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;

export interface Settings {
  quality: 'low' | 'medium' | 'high';
  fov: number;
  sensitivity: number;
  invertY: boolean;
  dragLook: boolean; // look by dragging instead of capturing the mouse
  volume: number;
  units: 'metric' | 'imperial';
  showMinimap: boolean;
  showLabels: boolean;
  showTrees: boolean;
}

const DEFAULTS: Settings = {
  quality: IS_TOUCH ? 'medium' : 'high',
  fov: 62,
  sensitivity: 1,
  invertY: false,
  dragLook: false,
  volume: 1,
  units: 'metric',
  showMinimap: true,
  showLabels: true,
  showTrees: true,
};

export function readJSON<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage blocked or full
  }
}

export const settings: Settings = { ...DEFAULTS, ...readJSON(KEY, {}) };

const listeners = new Set<() => void>();
export const onSettingsChange = (fn: () => void) => listeners.add(fn);

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings[key] = value;
  writeJSON(KEY, settings);
  for (const fn of listeners) fn();
}

// --- unit formatting (the world itself is always metric) ---
const imperial = () => settings.units === 'imperial';

export const fmtHeight = (m: number) =>
  `${Math.round(imperial() ? m * 3.28084 : m).toLocaleString()} ${imperial() ? 'ft' : 'm'}`;

export const fmtDist = (m: number) => {
  if (imperial()) {
    const mi = m / 1609.344;
    return mi < 0.2 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(1)} mi`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
};

export const fmtSpeed = (ms: number) =>
  imperial() ? `${Math.round(ms * 2.23694)} mph` : `${Math.round(ms * 3.6)} km/h`;
