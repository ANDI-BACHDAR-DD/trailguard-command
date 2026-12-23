import type { Profile } from "../geo/course";
import { climbBetween, flatMetres, stretches, type TrackPoint } from "../geo/effort";
import { slopeFactor } from "../geo/tobler";

/** Silence longer than this is a dead zone, and the way through it is reconstructed. */
export const GAP_SECONDS = 180;
/** Someone who came back within this distance was standing still, not travelling. */
const LEAST_PROGRESS_M = 100;

export type Reconstruction = { points: (TrackPoint & { speedKmh: number })[]; gainM: number; confidence: number };

/**
 * Adaptive Trajectory Gap Interpolation. The runner entered a dead zone at one place and time and came out at another.
 * In between they followed the course, slower uphill than down, so the time is shared out by effort instead of by metres.
 * Returns null when there is nothing to reconstruct.
 *
 * Confidence is how well the pace needed for the gap agrees with this runner's usual pace, and fades with its length:
 * a gap crossed at twice or half the usual speed starts at 0.5, and every four hours divide what is left by e.
 */
export function reconstructGap(profile: Profile, from: TrackPoint, to: TrackPoint, usualFlatKmh: number | null): Reconstruction | null {
  const seconds = (to.at - from.at) / 1000;
  if (seconds <= GAP_SECONDS || to.distance - from.distance < LEAST_PROGRESS_M) return null;
  const effort = flatMetres(profile, from.distance, to.distance);
  const flatKmh = (effort / seconds) * 3.6;

  // A point a minute, or 120 points for a very long gap.
  const step = Math.max(60, seconds / 120);
  const points: Reconstruction["points"] = [];
  let [done, next] = [0, step];
  for (const s of stretches(profile, from.distance, to.distance)) {
    const factor = slopeFactor(s.grade);
    const share = (s.to - s.from) / factor;
    // The last instant is left out: the runner's real position is already there.
    for (; next < seconds - 1 && (next / seconds) * effort <= done + share; next += step) {
      points.push({ at: from.at + next * 1000, distance: s.from + ((next / seconds) * effort - done) * factor, speedKmh: flatKmh * factor });
    }
    done += share;
  }
  const agreement = usualFlatKmh ? Math.min(flatKmh / usualFlatKmh, usualFlatKmh / flatKmh) : 0.7;
  const confidence = Math.min(1, Math.max(0.05, agreement * Math.exp(-seconds / (4 * 3600))));
  return { points, gainM: climbBetween(profile, from.distance, to.distance), confidence: Math.round(confidence * 100) / 100 };
}
