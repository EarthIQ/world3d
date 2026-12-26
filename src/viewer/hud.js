import { fmtHeight, fmtSpeed } from '../shared/settings.js';

// The status text in the corner: speed, heading, height, conditions.
export function hudText({ controls, camera, aboveGround, lighting, weather }) {
  const conditions = `${lighting.label} · ${weather.label}`;
  const heading = headingLabel(controls.yaw);
  return controls.mode === 'fly'
    ? `Flying ${fmtSpeed(controls.flySpeed)} · ${heading}\n${fmtHeight(camera.position.y)} · ${fmtHeight(aboveGround)} above ground\n${conditions}`
    : `Walking · ${heading}\nElevation ${fmtHeight(camera.position.y)}\n${conditions}`;
}

function headingLabel(yaw) {
  const deg = Math.round(((-yaw * 180 / Math.PI) % 360 + 360) % 360) % 360;
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return `${names[Math.round(deg / 45) % 8]} ${deg}°`;
}
