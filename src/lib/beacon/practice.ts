import { elevationAt, gradeAt, stretchAt, type ProfilePoint } from "../geo/course";
import { slopeFactor } from "../geo/tobler";

export type PracticeCourse = readonly (readonly [dist: number, lat: number, lng: number, ele: number, grade: number])[];
export const toProfile = (course: PracticeCourse): ProfilePoint[] => course.map(([dist_m, lat, lng, ele_m, grade_pct]) => ({ dist_m, lat, lng, ele_m, grade_pct }));

/** Where someone walking the course gets to in `seconds`, at the pace each slope allows. */
export function walk(profile: readonly ProfilePoint[], from: number, seconds: number, flatKmh: number): number {
  let [at, left] = [from, seconds];
  while (left > 0 && at < profile.at(-1)!.dist_m) {
    const speed = (flatKmh * slopeFactor(gradeAt(profile, at))) / 3.6;
    const end = profile[stretchAt(profile, at) + 1]!.dist_m;
    const step = Math.min(left, (end - at) / speed + 1e-6);
    at += step * speed;
    left -= step;
  }
  return Math.min(at, profile.at(-1)!.dist_m);
}

/** The position at a distance, moved sideways by some metres, as a phone there would report it. */
export function positionAt(profile: readonly ProfilePoint[], distance: number, aside = 0): { lat: number; lng: number; elevation: number } {
  const i = stretchAt(profile, distance);
  const [a, b] = [profile[i]!, profile[i + 1]!];
  const share = Math.min(1, Math.max(0, (distance - a.dist_m) / (b.dist_m - a.dist_m)));
  const [perLat, perLng] = [111_195, 111_195 * Math.cos((a.lat * Math.PI) / 180)];
  const [north, east] = [(b.lat - a.lat) * perLat, (b.lng - a.lng) * perLng];
  const length = Math.hypot(north, east) || 1;
  return { lat: a.lat + share * (b.lat - a.lat) - (aside * east) / length / perLat, lng: a.lng + share * (b.lng - a.lng) + (aside * north) / length / perLng, elevation: elevationAt(profile, distance) };
}
