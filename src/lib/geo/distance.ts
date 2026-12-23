import type { ProfilePoint } from "./course";
import type { LngLatEle } from "./sql";

const EARTH_RADIUS_M = 6_371_008.8;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres (haversine), combined with the height difference. */
export function distance3d(a: LngLatEle, b: LngLatEle): number {
  const h = Math.sin(radians(b[1] - a[1]) / 2) ** 2 + Math.cos(radians(a[1])) * Math.cos(radians(b[1])) * Math.sin(radians(b[0] - a[0]) / 2) ** 2;
  return Math.hypot(2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h)), b[2] - a[2]);
}

/**
 * The elevation profile of a course without a database: the same samples every 100 m that compile_route() stores.
 * For previews. PostGIS measures on the ellipsoid and stays the authority; the two agree to about 0.5 %.
 */
export function profileOf(course: readonly LngLatEle[], step = 100): ProfilePoint[] {
  const samples: ProfilePoint[] = [];
  let [total, next] = [0, 0];
  const add = (dist_m: number, [lng, lat, ele_m]: LngLatEle) => samples.push({ dist_m, ele_m, lat, lng, grade_pct: 0 });
  for (let i = 1; i < course.length; i++) {
    const [a, b] = [course[i - 1]!, course[i]!];
    const length = distance3d(a, b);
    for (; length > 0 && next <= total + length; next += step) {
      const part = (next - total) / length;
      add(next, [a[0] + part * (b[0] - a[0]), a[1] + part * (b[1] - a[1]), a[2] + part * (b[2] - a[2])]);
    }
    total += length;
  }
  if (total > (samples.at(-1)?.dist_m ?? 0)) add(total, course.at(-1)!);
  for (let i = 0; i < samples.length - 1; i++) {
    const [a, b] = [samples[i]!, samples[i + 1]!];
    const rise = b.ele_m - a.ele_m;
    a.grade_pct = (100 * rise) / Math.sqrt(Math.max((b.dist_m - a.dist_m) ** 2 - rise ** 2, 1));
  }
  return samples;
}
