import { stretchAt, type Profile } from "./course";
import { slopeFactor } from "./tobler";

/** Walks the course from one distance to another, in either direction, one stretch of constant slope at a time. */
export function* stretches(profile: Profile, from: number, to: number): Generator<{ from: number; to: number; grade: number }> {
  const direction = to >= from ? 1 : -1;
  const end = Math.min(Math.max(to, 0), profile.at(-1)!.dist_m);
  let at = Math.min(Math.max(from, 0), profile.at(-1)!.dist_m);
  // Going down the profile, a distance on a boundary belongs to the stretch below it.
  let i = stretchAt(profile, at);
  if (direction < 0 && at <= profile[i]!.dist_m && i > 0) i -= 1;
  while (direction > 0 ? at < end : at > end) {
    const next = direction > 0 ? Math.min(end, profile[i + 1]!.dist_m) : Math.max(end, profile[i]!.dist_m);
    if (next !== at) yield { from: at, to: next, grade: (direction * profile[i]!.grade_pct) / 100 };
    at = next;
    i += direction;
    if (i < 0 || i > profile.length - 2) break;
  }
}

/** The distance on flat ground that takes the same time. A steep kilometre can be worth two. */
export function flatMetres(profile: Profile, from: number, to: number): number {
  let total = 0;
  for (const s of stretches(profile, from, to)) total += Math.abs(s.to - s.from) / slopeFactor(s.grade);
  return total;
}

/** Metres climbed between two distances, ignoring wiggles under 5 m like the course compiler does. */
export function climbBetween(profile: Profile, from: number, to: number): number {
  let [gain, height, reference] = [0, 0, 0];
  for (const s of stretches(profile, from, to)) {
    // grade is rise over horizontal run, and the course measures distance along the slope.
    height += (Math.abs(s.to - s.from) * s.grade) / Math.sqrt(1 + s.grade ** 2);
    if (Math.abs(height - reference) >= 5) {
      gain += Math.max(0, height - reference);
      reference = height;
    }
  }
  return Math.round(gain);
}

export type TrackPoint = { at: number; distance: number };
const [MINUTE, KMH] = [60_000, 3.6];
/** Slower than this between two points is standing, not walking. */
const MOVING_KMH = 0.5;

/**
 * What a runner's own track says about them, with the slope taken out. Times in milliseconds.
 *   flatKmh  their speed on flat ground while moving, over the whole track. Null until there are 10 minutes of it.
 *   drop     how much slower the last 20 minutes were than the time before: 0.5 is half speed. Standing still counts
 *            as slow, resting at an aid station does not. Null when either part is too short to compare.
 */
export function readTrack(profile: Profile, track: readonly TrackPoint[], now: number, leftStationAt = -Infinity): { flatKmh: number | null; drop: number | null } {
  const sum = { all: { m: 0, s: 0 }, before: { m: 0, s: 0 }, recent: { m: 0, s: 0 } };
  const recentFrom = Math.max(now - 20 * MINUTE, leftStationAt);
  for (let i = 1; i < track.length; i++) {
    const [a, b] = [track[i - 1]!, track[i]!];
    const seconds = (b.at - a.at) / 1000;
    if (seconds <= 0) continue;
    const metres = flatMetres(profile, a.distance, b.distance);
    const moving = (Math.abs(b.distance - a.distance) / seconds) * KMH > MOVING_KMH;
    const add = (part: { m: number; s: number }) => { part.m += metres; part.s += seconds; };
    if (moving) add(sum.all);
    if (moving && b.at <= now - 30 * MINUTE) add(sum.before);
    if (a.at >= recentFrom) add(sum.recent);
  }
  const speed = ({ m, s }: { m: number; s: number }, least: number) => (s >= least * 60 ? (m / s) * KMH : null);
  const [before, recent] = [speed(sum.before, 20), speed(sum.recent, 10)];
  return { flatKmh: speed(sum.all, 10), drop: before && recent !== null ? Math.max(0, 1 - recent / before) : null };
}
