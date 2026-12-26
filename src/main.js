import { initAreaPicker } from './dashboard/area-picker.js';
import { initSceneList, renderSceneList } from './dashboard/scene-list.js';
import { initViewer, openScene } from './viewer/viewer.js';

initViewer(renderSceneList); // refresh the list when a scene is closed
initSceneList(openScene);
initAreaPicker(openScene);
