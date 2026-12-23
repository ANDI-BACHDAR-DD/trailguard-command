import { slopeFactor } from "./tobler";

/** One bend of the course: position, height, and metres from the start. */
export type Vertex = readonly [lng: number, lat: number, ele: number, m: number];
export type Place = { lat: number; lng: number };
export type Way = {
  seconds: number;
  /** Metres along the trail, and metres walked off it at both ends together. */
  distance: number; offTrail: number; climb: number;
  path: [lng: number, lat: number][];
  /** For every point of the path: seconds until there, and its distance from the start of the race. */
  times: number[]; marks: number[];
};
export type Pace = { flatKmh: number; offTrailKmh: number };

/** Two passes this close, side by side and in height, are one trail and someone can step from one to the other. */
const SAME_TRAIL_M = 15;
/** Neighbours along the course are always close. Only places this far apart by distance are a second pass. */
const SECOND_PASS_M = 100;
const CELL_M = 60;

type Link = { to: number; metres: number };
export type Network = { vertices: readonly Vertex[]; xy: readonly (readonly [number, number])[]; links: readonly (readonly Link[])[]; near: (x: number, y: number, radius: number) => Iterable<number>; project: (at: Place) => [number, number] };

/** The nearest point of segment i to (x, y): how far along it from 0 to 1, and how far away. */
function onSegment(xy: Network["xy"], i: number, x: number, y: number): { share: number; away: number } {
  const [[ax, ay], [bx, by]] = [xy[i]!, xy[i + 1]!];
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const share = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return { share, away: Math.hypot(ax + share * dx - x, ay + share * dy - y) };
}

/**
 * The course as a network of trails. An out-and-back course is one line on paper, but on the mountain its two halves are
 * the same path: a medic at the lake camp is not 56 km from a runner at the same camp on the way back. Wherever two
 * passes touch, they are joined, so a route may switch from one to the other and go either way.
 */
export function buildNetwork(vertices: readonly Vertex[]): Network {
  const [lng0, lat0] = vertices[0]!;
  const scale = Math.cos((lat0 * Math.PI) / 180) * 111_320;
  const project = ({ lat, lng }: Place): [number, number] => [(lng - lng0) * scale, (lat - lat0) * 110_574];
  const xy = vertices.map(([lng, lat]) => project({ lat, lng }));

  // Every segment is filed under each cell it runs through, sampled finely enough not to skip one.
  const cells = new Map<string, Set<number>>();
  for (let i = 0; i < xy.length - 1; i++) {
    const [[ax, ay], [bx, by]] = [xy[i]!, xy[i + 1]!];
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL_M / 2)) + 1;
    for (let s = 0; s <= steps; s++) {
      const key = `${Math.floor((ax + ((bx - ax) * s) / steps) / CELL_M)},${Math.floor((ay + ((by - ay) * s) / steps) / CELL_M)}`;
      (cells.get(key) ?? cells.set(key, new Set()).get(key)!).add(i);
    }
  }
  const near = function* (x: number, y: number, radius: number) {
    const seen = new Set<number>();
    const reach = Math.ceil(radius / CELL_M);
    const [cx, cy] = [Math.floor(x / CELL_M), Math.floor(y / CELL_M)];
    for (let i = cx - reach; i <= cx + reach; i++) for (let j = cy - reach; j <= cy + reach; j++) for (const s of cells.get(`${i},${j}`) ?? []) if (!seen.has(s)) { seen.add(s); yield s; }
  };

  const links: Link[][] = vertices.map(() => []);
  vertices.forEach(([, , ele, m], v) => {
    const [x, y] = xy[v]!;
    for (const s of near(x, y, SAME_TRAIL_M)) {
      const [a, b] = [vertices[s]!, vertices[s + 1]!];
      const { share, away } = onSegment(xy, s, x, y);
      if (away > SAME_TRAIL_M || Math.abs(a[3] + share * (b[3] - a[3]) - m) < SECOND_PASS_M || Math.abs(a[2] + share * (b[2] - a[2]) - ele) > SAME_TRAIL_M) continue;
      for (const [to, metres] of [[s, share * (b[3] - a[3])], [s + 1, (1 - share) * (b[3] - a[3])]] as const) {
        links[v]!.push({ to, metres: metres + away });
        links[to]!.push({ to: v, metres: metres + away });
      }
    }
  });
  return { vertices, xy, links, near, project };
}

const MAX_CLIMB = 0.6;
/** Seconds to walk between two heights over some metres of trail. Slope is what decides it, and it differs by direction. */
function walkSeconds(metres: number, rise: number, flatKmh: number): number {
  if (metres <= 0) return 0;
  // Rise over the horizontal, capped: two survey points a step apart are not a cliff.
  const run = Math.sqrt(Math.max(metres ** 2 - rise ** 2, 1));
  return (metres / (flatKmh * slopeFactor(Math.max(-MAX_CLIMB, Math.min(MAX_CLIMB, rise / run))))) * 3.6;
}

type Access = { segment: number; share: number; away: number; ele: number; at: [number, number]; m: number };
/** Every way onto the trail that is about as short as the shortest one. */
function accesses(net: Network, place: Place): Access[] {
  const [x, y] = net.project(place);
  let found: Access[] = [];
  // Wider and wider, so someone lost far from the course is still found.
  for (let radius = 100; found.length === 0 && radius < 200_000; radius *= 4) {
    for (const segment of radius <= 1600 ? net.near(x, y, radius) : net.xy.keys()) {
      if (segment >= net.xy.length - 1) continue;
      const { share, away } = onSegment(net.xy, segment, x, y);
      if (away > radius) continue;
      const [a, b] = [net.vertices[segment]!, net.vertices[segment + 1]!];
      const mix = (i: 0 | 1 | 2 | 3) => a[i] + share * (b[i] - a[i]);
      found.push({ segment, share, away, ele: mix(2), at: [mix(0), mix(1)], m: mix(3) });
    }
  }
  const best = found.reduce((least, f) => Math.min(least, f.away), Infinity);
  found = found.filter((f) => f.away <= best + SAME_TRAIL_M).sort((a, b) => a.away - b.away);
  return found.slice(0, 40);
}

/** The quickest way between two places along the trail, whichever direction that is. Dijkstra over the bends of the course. */
export function quickestWay(net: Network, from: Place, to: Place, pace: Pace): Way {
  const { vertices, links } = net;
  const off = (metres: number) => (metres / pace.offTrailKmh) * 3.6;
  const [starts, ends] = [accesses(net, from), accesses(net, to)];
  const best = new Float64Array(vertices.length).fill(Infinity);
  const previous = new Int32Array(vertices.length).fill(-1);
  const hop = new Float64Array(vertices.length);
  const startOf = new Map<number, Access>();
  const heap = new MinHeap();
  const offer = (v: number, seconds: number, via: number, metres: number) => {
    if (seconds >= best[v]!) return false;
    best[v] = seconds;
    previous[v] = via;
    hop[v] = metres;
    heap.push(seconds, v);
    return true;
  };
  const alongTo = (a: Access, vertex: number) => ({ metres: Math.abs(vertices[vertex]![3] - a.m), rise: vertices[vertex]![2] - a.ele });
  for (const a of starts) for (const v of [a.segment, a.segment + 1]) {
    const { metres, rise } = alongTo(a, v);
    if (offer(v, off(a.away) + walkSeconds(metres, rise, pace.flatKmh), -1, metres)) startOf.set(v, a);
  }
  for (let next = heap.pop(); next; next = heap.pop()) {
    const [seconds, v] = next;
    if (seconds > best[v]!) continue;
    const step = (to: number, metres: number) => offer(to, seconds + walkSeconds(metres, vertices[to]![2] - vertices[v]![2], pace.flatKmh), v, metres);
    if (v > 0) step(v - 1, vertices[v]![3] - vertices[v - 1]![3]);
    if (v < vertices.length - 1) step(v + 1, vertices[v + 1]![3] - vertices[v]![3]);
    for (const link of links[v]!) step(link.to, link.metres);
  }

  let arrival: { seconds: number; end: Access; vertex: number; start: Access | null } | null = null;
  const consider = (seconds: number, end: Access, vertex: number, start: Access | null) => { if (!arrival || seconds < arrival.seconds) arrival = { seconds, end, vertex, start }; };
  for (const end of ends) {
    for (const v of [end.segment, end.segment + 1]) {
      const { metres, rise } = alongTo(end, v);
      consider(best[v]! + walkSeconds(metres, -rise, pace.flatKmh) + off(end.away), end, v, null);
    }
    // Both on one straight piece: no bend in between to go through.
    for (const start of starts) if (start.segment === end.segment) consider(off(start.away) + walkSeconds(Math.abs(end.m - start.m), end.ele - start.ele, pace.flatKmh) + off(end.away), end, -1, start);
  }
  const { seconds, end, vertex, start: direct } = arrival! as { seconds: number; end: Access; vertex: number; start: Access | null };

  const way: number[] = [];
  for (let v = vertex; v !== -1; v = previous[v]!) way.push(v);
  way.reverse();
  const start = direct ?? startOf.get(way[0]!)!;
  const distance = direct ? Math.abs(end.m - start.m) : way.reduce((sum, v) => sum + hop[v]!, alongTo(end, vertex).metres);
  let [climb, reference] = [0, start.ele];
  // Wiggles under 5 m are survey noise, as everywhere else.
  for (const ele of [...way.map((v) => vertices[v]![2]), end.ele]) if (Math.abs(ele - reference) >= 5) { climb += Math.max(0, ele - reference); reference = ele; }
  const bends = way.map((v): [number, number] => [vertices[v]![0], vertices[v]![1]]);
  return { seconds, distance, offTrail: start.away + end.away, climb: Math.round(climb), path: [[from.lng, from.lat], start.at, ...bends, end.at, [to.lng, to.lat]],
    times: [0, off(start.away), ...way.map((v) => best[v]!), seconds - off(end.away), seconds], marks: [start.m, start.m, ...way.map((v) => vertices[v]![3]), end.m, end.m] };
}

/** Where someone is on a way after some seconds. */
export function placeOn(way: Way, seconds: number): Place & { m: number; arrived: boolean } {
  const { path, times, marks } = way;
  const i = times.findIndex((t) => t > seconds);
  if (i <= 0) { const last = i === 0 ? 0 : path.length - 1; return { lng: path[last]![0], lat: path[last]![1], m: marks[last]!, arrived: i !== 0 }; }
  const share = (seconds - times[i - 1]!) / (times[i]! - times[i - 1]!);
  const mix = (k: 0 | 1) => path[i - 1]![k] + share * (path[i]![k] - path[i - 1]![k]);
  // Where two passes meet, the distance jumps while the place does not. The nearer end says which pass it is.
  return { lng: mix(0), lat: mix(1), m: marks[share < 0.5 ? i - 1 : i]!, arrived: false };
}

/** A binary heap of (cost, vertex). Stale entries are skipped by the caller. */
class MinHeap {
  private readonly items: [number, number][] = [];
  push(cost: number, value: number) {
    const { items } = this;
    let i = items.push([cost, value]) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent]![0] <= items[i]![0]) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }
  pop(): [number, number] | undefined {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (!top || items.length === 0) return top;
    items[0] = last!;
    for (let i = 0; ;) {
      const [l, r] = [2 * i + 1, 2 * i + 2];
      let least = i;
      if (l < items.length && items[l]![0] < items[least]![0]) least = l;
      if (r < items.length && items[r]![0] < items[least]![0]) least = r;
      if (least === i) return top;
      [items[least], items[i]] = [items[i]!, items[least]!];
      i = least;
    }
  }
}
