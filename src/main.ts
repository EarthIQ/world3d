import { initAreaPicker } from './dashboard/area-picker.ts';
import { initSceneList, renderSceneList } from './dashboard/scene-list.ts';
import { initViewer, openScene } from './viewer/viewer.ts';

initViewer(renderSceneList); // refresh the list when a scene is closed
initSceneList(openScene);
initAreaPicker(openScene);
