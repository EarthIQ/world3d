# 3D Earth Valley & Terrain Builder

Explore real places in 3D, in your browser. Pick any spot on Earth and the app builds a true-to-scale scene from
elevation, satellite and map data, which you can fly over or walk through.

**Live demo: https://valley.kaditya97.com.np**

There is no server and there are no API keys: everything runs in the browser, and the scenes you build are stored there.

## Features

**Build a scene anywhere**

- Search for a place or pick a suggestion, choose an area of 2–15 km, and explore it moments later
- Rename and delete scenes, or export and import them as `.zip` files

**A world made from real data**

- Terrain at about 8 m per sample, covered with satellite imagery
- Forest where the land-cover map says there is forest
- Roads drawn from their OpenStreetMap tags: width, surface, lanes, markings and bridges, from highways to footpaths
- Buildings, rivers, moving traffic and wildlife
- Five times of day, four kinds of weather, and generated sound

**Find your way**

- A map you can click to go anywhere, and a list of peaks, villages, waterfalls and viewpoints to fly to
- Minimap, compass heading and floating place names
- Saved views and photos
- Record a video of your flight, up to five minutes with sound, and save it as an MP4
- Works with mouse and keyboard, or by touch on phones and tablets

## Run locally

You need [Node.js](https://nodejs.org) 20.19 or newer (on version 22, 22.12 or newer).

```sh
npm install
npm run dev
```

Then open the address it prints, normally http://localhost:5173.

| Command             | What it does                                                   |
| ------------------- | -------------------------------------------------------------- |
| `npm run dev`       | start the development server                                   |
| `npm run build`     | check the types and build the site into `dist/`                |
| `npm run preview`   | serve the built site locally                                   |
| `npm run typecheck` | check the types only                                           |
| `npm run lint`      | look for mistakes with oxlint (`lint:fix` repairs what it can) |
| `npm run format`    | format every file with oxfmt (`format:check` only reports)     |
| `npm run verify`    | test the controls in a browser (see [Checks](#checks))         |

## Controls

| Input     | Action                                                   |
| --------- | -------------------------------------------------------- |
| Mouse     | look                                                     |
| W A S D   | move (arrow keys work too)                               |
| Space / C | up / down (fly mode)                                     |
| Shift     | boost / run                                              |
| Scroll    | adjust fly speed                                         |
| F         | toggle fly ↔ walk (walk = eye height, clamped to ground) |
| L or 1–5  | time of day, dawn → night                                |
| R         | weather: clear → clouds → rain → snow                    |
| G         | map and places                                           |
| B         | save this view                                           |
| P         | save a photo                                             |
| V         | record a video, press again to stop                      |
| T         | place names on / off                                     |
| O         | settings                                                 |
| M         | sound on / off                                           |
| Esc       | pause                                                    |

On a touch screen, drag to look around and use the on-screen stick and buttons to move. If you would rather keep the mouse
pointer free on a computer, turn on **Drag to look** in the settings.

## How it works

1. **Download.** `src/data/downloader.ts` fetches the elevation, imagery, land-cover and OpenStreetMap data for the chosen
   area straight from public services.
2. **Process.** Elevation tiles become one height grid, with bad samples repaired. Land cover decides where trees grow, and
   the imagery decides how densely.
3. **Store.** The finished scene is saved in the browser's IndexedDB. Settings and saved views are kept in localStorage.
4. **Render.** `src/viewer/viewer.ts` loads the scene, creates the parts in `src/scene/` and runs the frame loop with
   [three.js](https://threejs.org).

Videos are recorded by the browser from the 3D canvas, then turned into an MP4 by ffmpeg compiled to WebAssembly
(`src/shared/mp4.ts`). Nothing is uploaded. ffmpeg is a 34 MB file that is only downloaded after the first recording. Chrome,
Edge and Safari finish in seconds; a browser that cannot record H.264 has to encode the video again, which takes about as long as the
recording.

## Project structure

```
index.html            page markup for every screen
src/
  main.ts             starts the app and connects the dashboard to the viewer
  dashboard/          start screen: scene list, area picker, import and export
  viewer/             inside a scene: frame loop, controls, map, places, labels, sound, video, settings panel
  scene/              what you see: terrain, forest, roads and buildings, sky, lighting, weather, wildlife
  data/               downloading and processing map data, and storing scenes
  shared/             settings and small helpers used everywhere
  styles/             base.css (theme, dashboard) and ui.css (in-scene interface)
public/               favicon
tools/inspect/        browser test
```

Good places to start:

| To change…                                   | Look in                        |
| -------------------------------------------- | ------------------------------ |
| road widths, surfaces and markings per class | `src/data/roads.ts`            |
| how dense trees are for each land-cover type | `src/data/forest-cover.ts`     |
| time-of-day looks                            | `src/scene/lighting.ts`        |
| weather types                                | `src/scene/weather.ts`         |
| suggested places in the area picker          | `src/dashboard/area-picker.ts` |

## Checks

The code is TypeScript in strict mode. Before committing, run `npm run format`, `npm run lint` and `npm run typecheck`.
The rules are in `tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json`.

`npm run verify` opens the app in a headless browser, builds a small made-up scene, tries the main controls and saves
screenshots to `shots/`. Start `npm run dev` first. It needs Node.js 22.18 or newer, which runs
TypeScript files directly. The first time, also install the test browser with `npx playwright install chromium`.

## Deployment

Every push to `main` builds the site and publishes it to GitHub Pages (`.github/workflows/static.yml`).

## Data sources and credits

| Data                     | Source                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Elevation                | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)                                                                               |
| Satellite imagery        | Esri World Imagery                                                                                                                              |
| Tree cover               | © [ESA WorldCover](https://esa-worldcover.org) project 2021, contains modified Copernicus Sentinel data, served by Microsoft Planetary Computer |
| Roads, buildings, places | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via the Overpass API                                                   |
| Place search             | [Nominatim](https://nominatim.org)                                                                                                              |

Built with [three.js](https://threejs.org), [Leaflet](https://leafletjs.com), [JSZip](https://stuk.github.io/jszip/),
[ffmpeg.wasm](https://ffmpegwasm.netlify.app) and [Vite](https://vite.dev). These services are free and shared, so check their usage terms before running a busy site on them.

## Known limits

- Scenes that cross the 180° date line, or lie above 80° latitude, cannot be built.
- Every scene grows the same three tree types (pine, cedar, oak), whatever the region.
- Scenes are stored in one browser. Export them to back them up or move them to another device.

## License

By Aditya Kushwaha (kaditya9711@gmail.com), under the [Apache License 2.0](LICENSE).
The sky shader from three.js (MIT) and the map data keep their own terms;
see [NOTICE](NOTICE).
