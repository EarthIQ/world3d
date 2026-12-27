// The shape of a saved scene and of the map data inside it.

export type LonLat = [lon: number, lat: number];

export interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

// Where the height grid sits in the web-mercator tile pyramid.
export interface HeightGrid {
  elevZoom: number;
  tileX0: number;
  tileY0: number;
  tileSize: number;
  gridW: number;
  gridH: number;
  metersPerPx: number;
}

export interface Chunk {
  cx: number;
  cy: number;
  step?: number;
}

export interface Manifest extends HeightGrid {
  bbox: Bbox;
  cols: number;
  rows: number;
  chunkTiles: number;
  chunkSpan: number;
  chunks: Chunk[];
  heightOffset: number;
  heightScale: number;
  heightMin: number;
  heightMax: number;
  mercPerPx?: number;
  latCenter?: number;
  k?: number;
  attribution?: string;
}

export type OsmTags = Partial<Record<string, string>>;

export type Surface = 'asphalt' | 'concrete' | 'paving' | 'gravel' | 'dirt' | 'wood' | 'steps';

// Everything optional is missing when OSM does not say, and in older scenes.
export interface Road {
  name: string;
  type: string;
  surface?: Surface;
  lanes?: number;
  width?: number;
  oneway?: boolean;
  marked?: boolean;
  bridge?: boolean;
  pts: LonLat[];
}

export interface Waterway {
  name: string;
  type: string;
  pts: LonLat[];
}

export interface Building {
  pts: LonLat[];
  levels: number;
  kind: string;
}

export interface OsmPlace {
  name: string;
  kind: 'village' | 'waterfall' | 'viewpoint' | 'peak';
  lon: number;
  lat: number;
  rank?: number;
}

export interface OsmData {
  roads: Road[];
  buildings: Building[];
  waterways?: Waterway[];
  places?: OsmPlace[];
}

export interface SceneData {
  id: string;
  name: string;
  bbox: Bbox;
  manifest: Manifest;
  heights: ArrayBuffer; // Uint16, see heightOffset and heightScale
  forest: Blob | null; // null when the browser could not encode the image
  osm: OsmData;
  textures: Record<string, Blob | null>; // satellite image per chunk, by "cx_cy"
  createdAt: number;
}

// What the start screen shows, without the heavy parts.
export interface SceneSummary {
  id: string;
  name: string;
  bbox: Bbox;
  createdAt: number;
  sizeEstimate: number;
  thumbnail: Blob | null;
}

export type OnProgress = (message: string, percent: number) => void;
