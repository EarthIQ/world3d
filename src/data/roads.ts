import type { LonLat, OsmTags, Road, Surface } from './types.ts';

// What OpenStreetMap tells us about a road, and how that should look.
// Shared by the downloader and village.ts, which draws the result.

// Default look per class. rank: who is drawn on top where roads cross.
// lines: lane markings the class normally has when paved.
interface RoadClass {
  width: number;
  rank: number;
  surface: Surface;
  lines: 'none' | 'center' | 'full';
  lanes?: number;
}

const CLASSES: Record<string, RoadClass> = {
  motorway: { width: 11, rank: 5, surface: 'asphalt', lines: 'full', lanes: 2 },
  trunk: { width: 9.5, rank: 5, surface: 'asphalt', lines: 'full', lanes: 2 },
  primary: { width: 8.5, rank: 5, surface: 'asphalt', lines: 'full', lanes: 2 },
  secondary: { width: 7.5, rank: 4, surface: 'asphalt', lines: 'full', lanes: 2 },
  tertiary: { width: 6.5, rank: 4, surface: 'asphalt', lines: 'center', lanes: 2 },
  unclassified: { width: 5.5, rank: 3, surface: 'asphalt', lines: 'none' },
  residential: { width: 5.5, rank: 3, surface: 'asphalt', lines: 'none' },
  living_street: { width: 5, rank: 3, surface: 'paving', lines: 'none' },
  service: { width: 3.8, rank: 2, surface: 'asphalt', lines: 'none' },
  pedestrian: { width: 5, rank: 2, surface: 'paving', lines: 'none' },
  track: { width: 3, rank: 1, surface: 'dirt', lines: 'none' },
  cycleway: { width: 2.5, rank: 1, surface: 'asphalt', lines: 'none' },
  bridleway: { width: 2, rank: 0, surface: 'dirt', lines: 'none' },
  footway: { width: 1.8, rank: 0, surface: 'paving', lines: 'none' },
  steps: { width: 2, rank: 0, surface: 'steps', lines: 'none' },
  path: { width: 1.3, rank: 0, surface: 'dirt', lines: 'none' },
};

// Index = the surface id used by the road shader in village.ts.
export const SURFACES: Surface[] = ['asphalt', 'concrete', 'paving', 'gravel', 'dirt', 'wood', 'steps'];
const UNPAVED = new Set<Surface>(['gravel', 'dirt']);

const SURFACE_OF: [RegExp, Surface][] = [
  [/^(asphalt|paved|premix|chipseal|black.?topped|tarmac|metal)/, 'asphalt'],
  [/^concrete/, 'concrete'],
  [/^(paving_stones|sett|cobblestone|unhewn_cobblestone|bricks?|stone|rock)/, 'paving'],
  [/^(gravel|fine_gravel|compacted|pebblestone|unpaved)/, 'gravel'],
  [/^(dirt|earth|ground|mud|sand|grass|clay|woodchips)/, 'dirt'],
  [/^wood/, 'wood'],
];

const TYPES = Object.keys(CLASSES).join('|');

// Overpass filter. Sidewalks, crossings, driveways and parking aisles are left
// out: in towns they outnumber the real roads many times over.
export const roadQuery = (bbox: string) =>
  `way["highway"~"^(${TYPES}|(motorway|trunk|primary|secondary|tertiary)_link)$"]["footway"!~"^(sidewalk|crossing)$"]["service"!~"^(driveway|parking_aisle)$"]["area"!="yes"](${bbox});`;

const positive = (text: string | undefined, max: number) => {
  const n = parseFloat(text ?? '');
  return n > 0 && n <= max ? n : undefined; // OSM has the odd "3800"
};

// OSM tags -> the few properties worth storing (undefined ones vanish in JSON).
export function roadFromTags(tags: OsmTags & { highway: string }, pts: LonLat[]): Road {
  const link = tags.highway.endsWith('_link');
  return {
    name: tags.name || tags.ref || '',
    type: tags.highway.replace('_link', ''),
    surface:
      SURFACE_OF.find(([re]) => re.test(tags.surface ?? ''))?.[1] ??
      (/grade[23]/.test(tags.tracktype ?? '') ? 'gravel' : undefined),
    lanes: positive(tags.lanes, 12) ?? (link ? 1 : undefined),
    width: /ft|'/.test(tags.width ?? '') ? undefined : positive(tags.width, 40),
    oneway: /^(yes|-1)$/.test(tags.oneway ?? '') || tags.junction === 'roundabout' || undefined,
    marked: tags.lane_markings === 'yes' ? true : tags.lane_markings === 'no' ? false : undefined,
    bridge: (!!tags.bridge && tags.bridge !== 'no') || undefined,
    pts,
  };
}

export const ROAD_PROPS = ['name', 'type', 'surface', 'lanes', 'width', 'oneway', 'marked', 'bridge'] as const;

// Join ways that share endpoints and all the given properties into long polylines.
export function chainWays<T extends { pts: LonLat[] }, K extends keyof T>(ways: T[], props: readonly K[]) {
  const close = (a: LonLat, b: LonLat) => Math.abs(a[0] - b[0]) < 2e-5 && Math.abs(a[1] - b[1]) < 2e-5;
  const groups = new Map<string, T[]>();
  for (const way of ways) {
    const key = JSON.stringify(props.map((p) => way[p]));
    const group = groups.get(key);
    if (group) group.push(way);
    else groups.set(key, [way]);
  }
  const chains: (Pick<T, K> & { pts: LonLat[] })[] = [];
  for (const group of groups.values()) {
    const shared = Object.fromEntries(props.map((p) => [p, group[0][p]])) as Pick<T, K>;
    const pool = group.map((w) => w.pts.slice());
    while (pool.length) {
      let chain = pool.pop()!;
      let grew = true;
      while (grew) {
        grew = false;
        for (let i = 0; i < pool.length; i++) {
          const c = pool[i];
          if (close(chain[chain.length - 1], c[0])) chain = chain.concat(c.slice(1));
          else if (close(chain[chain.length - 1], c[c.length - 1])) chain = chain.concat(c.slice(0, -1).reverse());
          else if (close(chain[0], c[c.length - 1])) chain = c.slice(0, -1).concat(chain);
          else if (close(chain[0], c[0])) chain = c.slice(1).reverse().concat(chain);
          else continue;
          pool.splice(i, 1);
          grew = true;
          break;
        }
      }
      chains.push({ ...shared, pts: chain });
    }
  }
  return chains;
}

// Stored road -> how to draw it. Also handles scenes saved before surfaces and
// lanes were kept: those fall back to what is typical for the class.
export function roadStyle(road: Road) {
  const cls = CLASSES[road.type] ?? CLASSES.unclassified;
  const surface = road.type === 'steps' ? 'steps' : (road.surface ?? cls.surface);
  const drivable = cls.rank >= 3;
  const lanes = road.lanes ?? (road.oneway && cls.lanes ? 1 : (cls.lanes ?? 1));
  const width =
    road.width ?? (drivable && road.lanes ? Math.max(road.lanes * 3.2 + (cls.rank === 5 ? 1.5 : 0.5), 3.5) : cls.width);
  let lines = cls.lines;
  if (road.marked === true && lines === 'none') lines = 'center';
  if (road.marked === false || UNPAVED.has(surface) || surface === 'paving') lines = 'none';
  return {
    width,
    lanes,
    rank: cls.rank - (UNPAVED.has(surface) ? 0.5 : 0), // pavement covers dirt at a junction
    surface: SURFACES.indexOf(surface),
    oneway: !!road.oneway,
    lines: { none: 0, center: 1, full: 2 }[lines],
    ruts: road.type === 'track',
    bridge: !!road.bridge,
  };
}

export const carriesTraffic = (road: Road) =>
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(road.type);
