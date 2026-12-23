import { distance3d } from "./distance";
import type { LngLatEle } from "./sql";

export const MAX_GPX_BYTES = 4 * 1024 * 1024;
const MAX_POINTS = 100_000;
/** Enough for a point every 10 m on a 100 km course. */
const KEEP_POINTS = 10_000;

/** What is wrong with a GPX file, in words for the person who chose it. */
export class GpxError extends Error {}

export type GpxCourse = { name: string | null; points: LngLatEle[] };

const TAG = /<(\/?)([A-Za-z_][\w.-]*(?::[\w.-]+)?)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string) => text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
  if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  return ENTITIES[name!.toLowerCase()] ?? all;
});
const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/**
 * Reads the course out of a GPX file: the points of its tracks, or of its routes when there are no tracks. A small strict
 * XML reader instead of a library: it runs in the browser for the preview and again on the server, keeps no tree in
 * memory, and refuses document types and entity definitions, which is where XML attacks live.
 */
export function parseGpx(xml: string): GpxCourse {
  if (/<!(DOCTYPE|ENTITY)/i.test(xml)) throw new GpxError("This file defines its own XML entities. Export it again from your mapping app as plain GPX.");
  const broken = () => new GpxError("This file is not complete or not valid XML. Export it again and try once more.");
  const text = xml.replace(/^\uFEFF/, "").replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, raw: string) => raw.replace(/&/g, "&amp;").replace(/</g, "&lt;"));

  const open: string[] = [];
  const found = { trkpt: [] as LngLatEle[], rtept: [] as LngLatEle[] };
  let name: string | null = null;
  let point: { kind: "trkpt" | "rtept"; lng: number; lat: number; ele: number | null } | null = null;
  let [missing, at, sawGpx] = [0, 0, false];
  while (true) {
    const next = text.indexOf("<", at);
    if (next === -1) {
      if (text.slice(at).trim()) throw broken();
      break;
    }
    const content = text.slice(at, next);
    if (open.length === 0 && content.trim()) throw broken();
    TAG.lastIndex = next;
    const tag = TAG.exec(text);
    if (!tag) throw broken();
    at = TAG.lastIndex;
    const [, closing, qualified, attributes, selfClosing] = tag;
    const element = localName(qualified!);

    if (closing) {
      if (open.pop() !== qualified) throw broken();
      const parent = open.length ? localName(open.at(-1)!) : "";
      if (element === "ele" && point && parent === point.kind) {
        const ele = content.trim() === "" ? NaN : Number(content);
        point.ele = Number.isFinite(ele) ? ele : null;
      } else if (element === "name" && ["trk", "rte", "metadata"].includes(parent)) name ??= decode(content).trim().slice(0, 120) || null;
      else if (point && element === point.kind) {
        if (point.ele === null) missing += 1;
        else found[point.kind].push([point.lng, point.lat, point.ele]);
        point = null;
      }
      continue;
    }
    if (open.length === 0) {
      if (sawGpx || element !== "gpx") throw new GpxError("This is not a GPX file. Look for “Export GPX” in your mapping app.");
      sawGpx = true;
    }
    if (element === "trkpt" || element === "rtept") {
      const given = Object.fromEntries([...attributes!.matchAll(ATTRIBUTE)].map((m) => [m[1]!, m[2] ?? m[3] ?? ""]));
      const [lat, lng] = [given.lat, given.lon].map((v) => (v?.trim() ? Number(v) : NaN)) as [number, number];
      if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) throw new GpxError("A point in this file has no valid latitude and longitude.");
      if (selfClosing) missing += 1;
      else point = { kind: element, lat, lng, ele: null };
    }
    if (!selfClosing) open.push(qualified!);
    if (open.length > 50 || found.trkpt.length + found.rtept.length > MAX_POINTS) throw new GpxError(`This file is too detailed. Keep it under ${MAX_POINTS.toLocaleString("en-US")} points.`);
  }
  if (open.length) throw broken();
  if (!sawGpx) throw new GpxError("This file is empty.");

  const points = found.trkpt.length ? found.trkpt : found.rtept;
  // A few points without height are gaps in a recording. Many mean the file has no heights, and those cannot be guessed.
  if (missing > points.length / 10) throw new GpxError("This course has no elevation. Add elevation data in your mapping app and export it again: climbs decide every projection here.");
  if (points.length < 2) throw new GpxError("This file has no track or route in it.");
  return { name, points: thin(points) };
}

/** Drops points that say nothing: first those within a metre of a straight line, then, if needed, within ever more. */
export function thin(points: readonly LngLatEle[], keep = KEEP_POINTS): LngLatEle[] {
  let result = simplify(points, 1);
  for (let tolerance = 2; result.length > keep; tolerance *= 2) result = simplify(points, tolerance);
  return result;
}

/** Douglas-Peucker in three dimensions, so a crest on a straight path survives. Works on a stack: courses can be long. */
export function simplify(points: readonly LngLatEle[], tolerance: number): LngLatEle[] {
  if (points.length < 3) return [...points];
  const scale = Math.cos((points[0]![1] * Math.PI) / 180) * 111_320;
  const flat = points.map(([lng, lat, ele]) => [lng * scale, lat * 110_574, ele] as const);
  const kept = new Uint8Array(points.length);
  kept[0] = kept[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [from, to] = [flat[a]!, flat[b]!];
    const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const length = dx * dx + dy * dy + dz * dz;
    let [worst, index] = [tolerance, -1];
    for (let i = a + 1; i < b; i++) {
      const p = flat[i]!;
      const share = length ? Math.min(1, Math.max(0, ((p[0] - from[0]) * dx + (p[1] - from[1]) * dy + (p[2] - from[2]) * dz) / length)) : 0;
      const away = Math.hypot(p[0] - from[0] - share * dx, p[1] - from[1] - share * dy, p[2] - from[2] - share * dz);
      if (away > worst) [worst, index] = [away, i];
    }
    if (index !== -1) {
      kept[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  return points.filter((_, i) => kept[i]);
}

/** A jump between two points this long is a mistake in the file, not a trail. */
export const longestStep = (points: readonly LngLatEle[]) => points.slice(1).reduce((most, p, i) => Math.max(most, distance3d(points[i]!, p)), 0);
