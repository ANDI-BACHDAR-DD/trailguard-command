import { slopeFactor } from "./tobler";

/** One entry of race_routes.elevation_profile. grade_pct is the slope from here to the next entry. */
export type ProfilePoint = { dist_m: number; ele_m: number; lat: number; lng: number; grade_pct: number };
export type Profile = readonly ProfilePoint[];

/** Index of the stretch that contains a distance. */
export function stretchAt(profile: Profile, distance: number): number {
  let [low, high] = [0, profile.length - 2];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (profile[middle]!.dist_m <= distance) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

export const gradeAt = (profile: Profile, distance: number) => profile[stretchAt(profile, distance)]!.grade_pct / 100;

export function elevationAt(profile: Profile, distance: number): number {
  const i = stretchAt(profile, distance);
  const [a, b] = [profile[i]!, profile[i + 1]!];
  const part = Math.min(1, Math.max(0, (distance - a.dist_m) / (b.dist_m - a.dist_m)));
  return a.ele_m + part * (b.ele_m - a.ele_m);
}

/** Legs get heavier: 1.2 % slower for every hour on the course, down to 70 % of the starting speed. */
export const freshness = (elapsedSeconds: number) => Math.max(0.7, 1 - 0.012 * (elapsedSeconds / 3600));

/** Speed at one place and time, for someone who runs `flatKmh` on flat ground when fresh. */
export const speedAt = (profile: Profile, distance: number, flatKmh: number, elapsedSeconds: number) =>
  flatKmh * slopeFactor(gradeAt(profile, distance)) * freshness(elapsedSeconds);

/** Moving time in seconds from one distance to another, one 100 m stretch at a time because slope decides the speed. */
export function travelSeconds(profile: Profile, from: number, to: number, flatKmh: number, elapsedSeconds = 0): number {
  let [at, total] = [from, 0];
  for (let i = stretchAt(profile, from); at < to && i < profile.length - 1; i++) {
    const end = Math.min(to, profile[i + 1]!.dist_m);
    total += (end - at) / (speedAt(profile, at, flatKmh, elapsedSeconds + total) / 3.6);
    at = end;
  }
  return total;
}
