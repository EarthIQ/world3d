import * as THREE from 'three';
import { ATMO, ATMO_FOG_PARS } from './atmosphere.ts';
import { context2d } from '../shared/dom.ts';
import type { Terrain } from './terrain.ts';

// Weather, layered on top of the time-of-day presets. A mode is a set of
// grading numbers (cloud cover, haze multiplier, grey-out, exposure...) that
// lighting.ts composes with the active preset every frame, plus precipitation.
// Everything is procedural: an FBM cloud deck on one big plane, and one
// GPU-wrapped particle cloud that serves as rain or snow (positions live
// entirely in the vertex shader — zero per-frame CPU work).
//
// Snow accumulation (terrain whitening, frosted canopy) eases in over ~10 s
// while the flakes start falling immediately, so a snowstorm builds the way
// a real one does.

// How the weather changes the active time-of-day preset
export interface WeatherGrade {
  cover: number;
  dark: number;
  hazeMul: number;
  vfAdd: number;
  exposureMul: number;
  grey: number;
  glowMul: number;
  starsMul: number;
  snow: number; // lying on the ground
  snowFall: number; // in the air
  wet: number;
  rain: number;
  windAud: number;
}

type WeatherMode = Omit<WeatherGrade, 'snowFall'> & { key: string; label: string };

const MODES: WeatherMode[] = [
  {
    key: 'clear',
    label: 'Clear skies',
    cover: 0.12,
    dark: 0.06,
    hazeMul: 1,
    vfAdd: 0,
    exposureMul: 1,
    grey: 0,
    glowMul: 1,
    starsMul: 1,
    snow: 0,
    wet: 0,
    rain: 0,
    windAud: 1,
  },
  {
    key: 'clouds',
    label: 'Drifting clouds',
    cover: 0.52,
    dark: 0.26,
    hazeMul: 1.35,
    vfAdd: 0,
    exposureMul: 0.95,
    grey: 0.22,
    glowMul: 0.6,
    starsMul: 0.3,
    snow: 0,
    wet: 0,
    rain: 0,
    windAud: 1.3,
  },
  {
    key: 'storm',
    label: 'Rainstorm',
    cover: 1.0,
    dark: 0.62,
    hazeMul: 3.2,
    vfAdd: 1.0e-4,
    exposureMul: 0.76,
    grey: 0.78,
    glowMul: 0,
    starsMul: 0,
    snow: 0,
    wet: 1,
    rain: 1,
    windAud: 2.4,
  },
  {
    key: 'snow',
    label: 'Snowfall',
    cover: 0.95,
    dark: 0.3,
    hazeMul: 2.4,
    vfAdd: 0.7e-4,
    exposureMul: 0.9,
    grey: 0.6,
    glowMul: 0.05,
    starsMul: 0,
    snow: 1,
    wet: 0,
    rain: 0,
    windAud: 1.7,
  },
];

const LERP_KEYS = [
  'cover',
  'dark',
  'hazeMul',
  'vfAdd',
  'exposureMul',
  'grey',
  'glowMul',
  'starsMul',
  'wet',
  'rain',
  'windAud',
] as const;

export class Weather {
  index = 0;
  mod: WeatherGrade = { ...MODES[0], snow: 0, snowFall: 0 };
  from: WeatherGrade = { ...this.mod };
  to = MODES[0];
  t = 1;
  time = { value: 0 };
  clouds = makeCloudDeck(this.time);
  precip = makePrecip(this.time);
  _snowAccum = 0;

  constructor(scene: THREE.Scene, terrain: Terrain) {
    // keep the deck above the summits of high-altitude scenes
    this.clouds.position.y = Math.max(4400, terrain.m.heightMax + 1200);
    scene.add(this.clouds);
    scene.add(this.precip);
  }

  get current() {
    return MODES[this.index].key;
  }
  get label() {
    return MODES[this.index].label;
  }
  get transitioning() {
    return this.t < 1;
  }

  set(index: number) {
    this.index = ((index % MODES.length) + MODES.length) % MODES.length;
    this.from = { ...this.mod };
    this.to = MODES[this.index];
    this.t = 0;
    return MODES[this.index].label;
  }

  cycle() {
    return this.set(this.index + 1);
  }

  update(dt: number, camera: THREE.Camera) {
    this.time.value += dt;
    if (this.t < 1) {
      this.t = Math.min(1, this.t + dt / 4);
      const f = this.t * this.t * (3 - 2 * this.t);
      for (const k of LERP_KEYS) this.mod[k] = this.from[k] + (this.to[k] - this.from[k]) * f;
      this.mod.snowFall = this.from.snowFall + (this.to.snow - this.from.snowFall) * f;
    }
    // snow blankets the ground (and melts) slower than the flakes fall
    this._snowAccum += (this.to.snow - this._snowAccum) * (1 - Math.exp(-dt / 6));
    this.mod.snow = this._snowAccum;

    const cu = this.clouds.material.uniforms;
    cu.uCover.value = this.mod.cover;
    cu.uDark.value = this.mod.dark;

    const pu = this.precip.material.uniforms;
    const intensity = Math.max(this.mod.rain, this.mod.snowFall);
    pu.uIntensity.value = intensity;
    pu.uSnowMix.value = this.mod.snowFall / Math.max(this.mod.rain + this.mod.snowFall, 1e-4);
    this.precip.visible = intensity > 0.02;
    this.precip.position.copy(camera.position); // particles wrap in a box around the camera
  }

  // called by lighting.applyState with the weather-graded palette
  applyLight(fogColor: THREE.Color, tint: THREE.Color) {
    const cu = this.clouds.material.uniforms;
    cu.uLight.value
      .copy(fogColor)
      .lerp(WHITE, 0.55)
      .multiplyScalar(1 - this.mod.dark * 0.2);
    cu.uShade.value.copy(fogColor).multiplyScalar(0.52 - this.mod.dark * 0.22);
    this.precip.material.uniforms.uColor.value.copy(fogColor).lerp(WHITE, 0.45).multiply(tint);
  }
}

const WHITE = new THREE.Color(1, 1, 1);

// One big plane at 4.4 km ASL or higher; FBM noise gives cumulus blobs at partial
// cover and a solid grey ceiling at full cover. Distant clouds melt into the
// haze via the shared atmosphere model.
function makeCloudDeck(time: THREE.IUniform<number>) {
  const geo = new THREE.PlaneGeometry(64000, 46000);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: time,
      uCover: { value: 0.12 },
      uDark: { value: 0.06 },
      uLight: { value: new THREE.Color(1, 1, 1) },
      uShade: { value: new THREE.Color(0.6, 0.62, 0.66) },
      ...ATMO.uniforms,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime, uCover, uDark;
      uniform vec3 uLight, uShade, uAtmoFogColor;
      varying vec3 vWorld;
      ${ATMO_FOG_PARS}

      float chash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float cnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(chash(i), chash(i + vec2(1, 0)), f.x),
                   mix(chash(i + vec2(0, 1)), chash(i + vec2(1, 1)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5, s = 0.0;
        for (int i = 0; i < 6; i++) {
          v += a * cnoise(p);
          s += a;
          p = p * 2.02 + 19.1;
          a *= 0.55;
        }
        return v / s; // normalized so the threshold has full [0,1] range to work with
      }

      void main() {
        vec2 q = vWorld.xz * 1.05e-4 + vec2(uTime * 0.0021, uTime * 0.0012);
        vec2 warp = vec2(cnoise(q * 2.6 + 4.7), cnoise(q * 2.2 + 9.3)) - 0.5;
        float n = fbm(q + warp * 0.45);
        float th = mix(0.74, 0.07, uCover); // cover slides the FBM threshold
        float body = smoothstep(th, th + 0.18, n);       // crisp cumulus core
        float wisp = smoothstep(th - 0.12, th + 0.3, n) * 0.35; // soft fringes
        float a = max(body, wisp);
        if (a < 0.01) discard;
        float depth = smoothstep(th, th + 0.45, n);
        vec3 col = mix(uLight, uShade, depth * (0.5 + uDark * 0.5));
        col = atmoApply(col, uAtmoFogColor, vWorld, cameraPosition);
        vec2 e = abs(vWorld.xz) / vec2(30000.0, 21500.0);
        float edge = 1.0 - smoothstep(0.72, 1.0, max(e.x, e.y));
        gl_FragColor = vec4(col, min(a, 0.96) * edge);
      }
    `,
  });
  mat.toneMapped = false;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 4400;
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  return mesh;
}

// 6000 particles wrapped in a 120 m box around the camera. The same cloud is
// rain (fast, streak sprite) or snow (slow, fluttering disc) via uSnowMix.
function makePrecip(time: THREE.IUniform<number>) {
  const N = 6000;
  const rand = new Float32Array(N * 4);
  for (let i = 0; i < rand.length; i++) rand[i] = Math.random();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); // unused, required
  geo.setAttribute('aRand', new THREE.BufferAttribute(rand, 4));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: time,
      uSnowMix: { value: 0 },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(0.8, 0.85, 0.9) },
      uTexRain: { value: makeStreakTexture() },
      uTexSnow: { value: makeFlakeTexture() },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aRand;
      uniform float uTime, uSnowMix, uIntensity;
      varying float vFade;
      void main() {
        vec3 box = vec3(120.0, 80.0, 120.0);
        float fall = mix(14.0, 1.7, uSnowMix);
        vec3 off = vec3(
          uTime * 1.3 + uSnowMix * sin(uTime * 0.8 + aRand.w * 6.283) * 5.0,
          -fall * uTime * (0.8 + 0.4 * aRand.w),
          uTime * 0.6 + uSnowMix * cos(uTime * 0.66 + aRand.w * 6.283) * 5.0
        );
        vec3 local = mod(aRand.xyz * box + off, box) - 0.5 * box;
        vec4 mv = viewMatrix * vec4(cameraPosition + local, 1.0);
        gl_Position = projectionMatrix * mv;
        float d = max(-mv.z, 3.0);
        gl_PointSize = clamp(mix(0.55, 0.12, uSnowMix) * (1.0 + aRand.w * 0.6) * 640.0 / d, 1.0, 42.0);
        vFade = (1.0 - smoothstep(0.7, 1.0, length(local.xz) / 60.0)) * uIntensity * smoothstep(2.0, 7.0, d);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uSnowMix;
      uniform vec3 uColor;
      uniform sampler2D uTexRain, uTexSnow;
      varying float vFade;
      void main() {
        vec4 t = mix(texture2D(uTexRain, gl_PointCoord), texture2D(uTexSnow, gl_PointCoord), uSnowMix);
        float a = t.a * vFade * mix(0.34, 0.85, uSnowMix);
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
  mat.toneMapped = false;
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  points.visible = false;
  return points;
}

function makeStreakTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const ctx = context2d(c);
  const g = ctx.createLinearGradient(0, 0, 0, 32);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(13, 0, 6, 32);
  return new THREE.CanvasTexture(c);
}

function makeFlakeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const ctx = context2d(c);
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}
