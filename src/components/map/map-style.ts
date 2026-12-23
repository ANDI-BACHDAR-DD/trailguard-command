import type { Feature, FeatureCollection, GeoJsonProperties, LineString, Polygon } from "geojson";
import type { ExpressionSpecification, RasterDEMSourceSpecification, StyleSpecification } from "maplibre-gl";
import type { Vertex } from "@/lib/geo/network";
import type { Profile } from "@/lib/geo/course";
import { stretchAt } from "@/lib/geo/course";

/** Height tints, the same ones the elevation profile is printed in: valley green to bare summit rock. */
const TINTS: [number, string][] = [[0, "#cfe3c4"], [500, "#dbe7c6"], [1000, "#e8e9c4"], [1500, "#eee3ba"], [2000, "#ebd6ab"], [2500, "#e1c49d"], [3000, "#d5b396"], [3500, "#dcc9c0"], [4500, "#f3efed"]];

/** How steep the course is, whichever way it is walked. One hue from light to dark, on a white casing. */
export const STEEPNESS = [
  { from: 0, label: "under 10%", color: "#cf7fbf" },
  { from: 10, label: "10 to 20%", color: "#ab3f97" },
  { from: 20, label: "20 to 35%", color: "#7c1a6b" },
  { from: 35, label: "over 35%", color: "#3f0836" },
] as const;

export const AMBER = "#d97a00";
export const RESCUE = "#1b5fa8";

/**
 * A relief map drawn in the browser from open data, without a key: heights from the Terrarium tiles on AWS, water, paths
 * and names from OpenFreeMap. Contours are computed from the same height tiles by maplibre-contour.
 */
export function reliefStyle(dem: { shared: string; contours: string }): StyleSpecification {
  const heights: RasterDEMSourceSpecification = { type: "raster-dem", encoding: "terrarium", tiles: [dem.shared], tileSize: 256, maxzoom: 13 };
  const major: ExpressionSpecification = ["==", ["get", "level"], 1];
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      heights: { ...heights, attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">Heights: Tilezen, SRTM</a>' },
      // MapLibre wants the surface and the shading in separate sources, or one of them gets the wrong resolution.
      terrain: heights,
      contours: { type: "vector", tiles: [dem.contours], maxzoom: 15 },
      land: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
    },
    terrain: { source: "terrain", exaggeration: 1.25 },
    sky: { "sky-color": "#b9d5e6", "horizon-color": "#eef4f2", "fog-color": "#eef4f2", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.85 },
    light: { anchor: "viewport", intensity: 0.3 },
    layers: [
      { id: "ground", type: "background", paint: { "background-color": "#dbe7c6" } },
      { id: "tints", type: "color-relief", source: "heights", paint: { "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...TINTS.flat()] as unknown as ExpressionSpecification } },
      { id: "forest", type: "fill", source: "land", "source-layer": "landcover", filter: ["==", ["get", "class"], "wood"], paint: { "fill-color": "#4f8a4c", "fill-opacity": 0.16 } },
      { id: "shade", type: "hillshade", source: "heights", paint: { "hillshade-exaggeration": 0.45, "hillshade-shadow-color": "#5a4636", "hillshade-highlight-color": "#fffaf0", "hillshade-accent-color": "#7a5f45" } },
      // Below the water: a lake's surface in the height data is never quite level, and would be covered in rings.
      { id: "contours", type: "line", source: "contours", "source-layer": "contours", paint: { "line-color": "#9a6a3c", "line-opacity": ["case", major, 0.65, 0.3], "line-width": ["case", major, 1.1, 0.6] } },
      { id: "contour-heights", type: "symbol", source: "contours", "source-layer": "contours", minzoom: 12, filter: major, layout: { "symbol-placement": "line", "text-field": ["concat", ["number-format", ["get", "ele"], {}], " m"], "text-font": ["Noto Sans Regular"], "text-size": 10.5 }, paint: { "text-color": "#7d532c", "text-halo-color": "#f4ead6", "text-halo-width": 1.2 } },
      { id: "water", type: "fill", source: "land", "source-layer": "water", paint: { "fill-color": "#8fc1da" } },
      { id: "streams", type: "line", source: "land", "source-layer": "waterway", minzoom: 10, paint: { "line-color": "#6aa9c7", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 15, 2] } },
      { id: "roads", type: "line", source: "land", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]]], paint: { "line-color": "#ffffff", "line-opacity": 0.85, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 15, 4] } },
      { id: "paths", type: "line", source: "land", "source-layer": "transportation", minzoom: 11, filter: ["in", ["get", "class"], ["literal", ["path", "track"]]], paint: { "line-color": "#6b5644", "line-dasharray": [3, 2], "line-width": 1 } },
      { id: "lakes", type: "symbol", source: "land", "source-layer": "water_name", layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Italic"], "text-size": 12, "text-max-width": 7 }, paint: { "text-color": "#1f5877", "text-halo-color": "#d6eaf3", "text-halo-width": 1.2 } },
      { id: "villages", type: "symbol", source: "land", "source-layer": "place", filter: ["in", ["get", "class"], ["literal", ["city", "town", "village"]]], layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 8, 10, 14, 14] }, paint: { "text-color": "#2c3a34", "text-halo-color": "#ffffff", "text-halo-width": 1.4 } },
      { id: "peaks", type: "symbol", source: "land", "source-layer": "mountain_peak", minzoom: 9, filter: ["has", "name"], layout: { "text-field": ["concat", "▲ ", ["get", "name"], ["case", ["has", "ele"], ["concat", "\n", ["number-format", ["get", "ele"], {}], " m"], ""]], "text-font": ["Noto Sans Bold"], "text-size": 11.5 }, paint: { "text-color": "#3b2a1c", "text-halo-color": "#fbf4e9", "text-halo-width": 1.4 } },
    ],
  };
}

type Line = Feature<LineString>;
const line = (coordinates: [number, number][], properties: GeoJsonProperties = {}): Line => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
export const collection = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });

/** The course cut where its steepness changes class, so one layer can colour it. */
export function steepnessLines(vertices: readonly Vertex[], profile: Profile): FeatureCollection {
  const classAt = (m: number) => STEEPNESS.findLastIndex((s) => Math.abs(profile[stretchAt(profile, m)]!.grade_pct) >= s.from);
  const features: Line[] = [];
  let [current, points]: [number, [number, number][]] = [-1, []];
  for (let i = 0; i < vertices.length - 1; i++) {
    const [a, b] = [vertices[i]!, vertices[i + 1]!];
    const steep = classAt((a[3] + b[3]) / 2);
    if (steep !== current) {
      if (points.length) features.push(line(points, { steep: current }));
      [current, points] = [steep, [[a[0], a[1]]]];
    }
    points.push([b[0], b[1]]);
  }
  if (points.length) features.push(line(points, { steep: current }));
  return collection(features);
}

/** The position on the course at a distance from the start. */
export function courseAt(vertices: readonly Vertex[], m: number): { lng: number; lat: number; ele: number } {
  let [low, high] = [0, vertices.length - 2];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (vertices[middle]![3] <= m) low = middle;
    else high = middle - 1;
  }
  const [a, b] = [vertices[low]!, vertices[low + 1]!];
  const share = Math.min(1, Math.max(0, (m - a[3]) / (b[3] - a[3] || 1)));
  return { lng: a[0] + share * (b[0] - a[0]), lat: a[1] + share * (b[1] - a[1]), ele: a[2] + share * (b[2] - a[2]) };
}

/** The bends between two distances, for a stretch that was reconstructed. */
export function slice(vertices: readonly Vertex[], from: number, to: number, properties?: GeoJsonProperties): Line {
  const [start, end] = [courseAt(vertices, from), courseAt(vertices, to)];
  return line([[start.lng, start.lat], ...vertices.filter((v) => v[3] > from && v[3] < to).map((v): [number, number] => [v[0], v[1]]), [end.lng, end.lat]], properties);
}

/** A recorded track, broken where it was reconstructed. */
export function recorded(points: readonly (readonly [lng: number, lat: number, guessed: boolean])[]): FeatureCollection {
  const features: Line[] = [];
  let run: [number, number][] = [];
  const end = () => { if (run.length > 1) features.push(line(run)); run = []; };
  for (const [lng, lat, guessed] of points) { if (guessed) end(); else run.push([lng, lat]); }
  end();
  return collection(features);
}

/** A circle on the ground, for a station's geofence. */
export function ring({ lng, lat }: { lng: number; lat: number }, radius: number): Feature<Polygon> {
  const [dLat, dLng] = [radius / 110_574, radius / (111_320 * Math.cos((lat * Math.PI) / 180))];
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [Array.from({ length: 49 }, (_, i) => [lng + dLng * Math.cos((i / 24) * Math.PI), lat + dLat * Math.sin((i / 24) * Math.PI)])] } };
}
export const way = (path: [number, number][]) => collection([line(path)]);

/** A dot every kilometre, with a number to show at each size of the map. */
export function kilometres(vertices: readonly Vertex[], total: number): FeatureCollection {
  return collection(Array.from({ length: Math.floor(total / 1000) }, (_, i) => {
    const { lng, lat } = courseAt(vertices, (i + 1) * 1000);
    const [km, every] = [i + 1, (i + 1) % 10 === 0 ? 10 : (i + 1) % 5 === 0 ? 5 : 1];
    return { type: "Feature", properties: { km, every }, geometry: { type: "Point", coordinates: [lng, lat] } };
  }));
}

/**
 * The compass direction to look in for the whole course: from its middle towards the highest point, so that the mountain
 * stands behind the runners and not in front of them.
 */
export function towardsSummit(vertices: readonly Vertex[]): number {
  const [lngs, lats] = [vertices.map((v) => v[0]), vertices.map((v) => v[1])];
  const middle = (values: number[]) => (values.reduce((a, b) => Math.min(a, b), Infinity) + values.reduce((a, b) => Math.max(a, b), -Infinity)) / 2;
  const [lng, lat] = [middle(lngs), middle(lats)];
  const top = vertices.reduce((best, v) => (v[2] > best[2] ? v : best));
  const [east, north] = [(top[0] - lng) * Math.cos((lat * Math.PI) / 180), top[1] - lat];
  return Math.hypot(east, north) < 0.005 ? 0 : Math.round((Math.atan2(east, north) * 180) / Math.PI);
}

/** The camera that shows the whole course in a box of this size, looking in a compass direction. */
export function cameraFor(vertices: readonly Vertex[], bearing: number, box: { width: number; height: number }, margin = 56): { center: [lng: number, lat: number]; zoom: number } {
  // Web Mercator, in units of the world's width, turned so that the direction looked in is up.
  const turn = (bearing * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const down = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [lng, lat] of vertices) {
    const [x, y] = [lng / 360 + 0.5, down(lat)];
    const [across, along] = [x * cos + y * sin, -x * sin + y * cos];
    [left, right, top, bottom] = [Math.min(left, across), Math.max(right, across), Math.min(top, along), Math.max(bottom, along)];
  }
  const [across, along] = [(left + right) / 2, (top + bottom) / 2];
  const [x, y] = [across * cos - along * sin, across * sin + along * cos];
  const room = (size: number) => Math.max(80, size - 2 * margin);
  const zoom = Math.log2(Math.min(room(box.width) / (right - left), room(box.height) / (bottom - top)) / 512);
  return { center: [(x - 0.5) * 360, (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90], zoom };
}
