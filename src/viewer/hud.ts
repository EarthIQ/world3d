import type * as THREE from 'three';
import type { Lighting } from '../scene/lighting.ts';
import type { Weather } from '../scene/weather.ts';
import { fmtHeight, fmtSpeed } from '../shared/settings.ts';
import type { ExploreControls } from './controls.ts';

interface HudState {
  controls: ExploreControls;
  camera: THREE.Camera;
  aboveGround: number;
  lighting: Lighting;
  weather: Weather;
}

// The status text in the corner: speed, heading, height, conditions.
export function hudText({ controls, camera, aboveGround, lighting, weather }: HudState) {
  const conditions = `${lighting.label} · ${weather.label}`;
  const heading = headingLabel(controls.yaw);
  return controls.mode === 'fly'
    ? `Flying ${fmtSpeed(controls.flySpeed)} · ${heading}\n${fmtHeight(camera.position.y)} · ${fmtHeight(aboveGround)} above ground\n${conditions}`
    : `Walking · ${heading}\nElevation ${fmtHeight(camera.position.y)}\n${conditions}`;
}

function headingLabel(yaw: number) {
  const deg = Math.round(((((-yaw * 180) / Math.PI) % 360) + 360) % 360) % 360;
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return `${names[Math.round(deg / 45) % 8]} ${deg}°`;
}
