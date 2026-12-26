import { downloadFile } from '../shared/download-file.js';
import { showToast } from '../shared/toast.js';

const CREDITS = 'Imagery: Esri · Elevation: AWS Terrain Tiles · Tree cover: © ESA WorldCover 2021 · © OpenStreetMap';

// A transparent image with the data credits in the corner, for photos and video.
export function creditsLayer(width, height) {
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const ctx = layer.getContext('2d');
  const size = Math.max(10, Math.round(height / 80));
  ctx.font = `${size}px sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.shadowColor = '#000';
  ctx.shadowBlur = 4;
  ctx.fillText(CREDITS, width - size, height - size, width - size * 2);
  return layer;
}

// Save the current frame with data credits. Call right after rendering: the
// browser clears the canvas at the end of the task.
export function savePhoto(src, title) {
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);
  ctx.drawImage(creditsLayer(out.width, out.height), 0, 0);
  out.toBlob((blob) => {
    if (!blob) return showToast('Could not save the photo');
    downloadFile(blob, `${title.replace(/[^\p{L}\p{N}]+/gu, '_')}_${Date.now()}.png`);
    showToast('Photo saved to your downloads');
  }, 'image/png');
}
