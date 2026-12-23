import type { Profile } from "../geo/course";
import { createRandom } from "../race/random";
import { flatSpeedFor, type Stop } from "../race/simulate";
import { RUNNERS, STATIONS, type DemoRunner } from "./data";

const MINUTE = 60;

/** Everything about a demo runner that chance decides, drawn from one seed. The same arguments give the same race. */
export type RunnerPlan = DemoRunner & {
  index: number; stops: Stop[]; flatKmh: number;
  /** Seconds after the start: the last signal, and for how long before it they had not moved. */
  pinged: number; stopped: number;
  battery: number; pulse: number;
};

/**
 * `quiet` leaves out what is already going on in the standing demo (a dead zone, someone not moving), because the
 * simulator brings its own events. Its signals start close together, so no runner begins with a gap.
 */
export function planField(profile: Profile, elapsed: number, quiet = false): RunnerPlan[] {
  const random = createRandom(100);
  const summit = profile.reduce((best, p) => (p.ele_m > best.ele_m ? p : best));
  const placed = {
    valley: 31_000,
    "crater descent": 23_600,
    // Between two stations and below the rescue units, so that who gets there first is a real question.
    "lake descent": 28_400,
    "summit ridge": profile.find((p) => p.ele_m >= 3400 && p.dist_m < summit.dist_m)!.dist_m,
  };
  return RUNNERS.map(({ silentMinutes, stoppedMinutes, lost, ...r }, index) => {
    const stops = STATIONS.map((s, i) => ({ sequence: i + 1, distance: s.distance, dwellSeconds: Math.round(s.dwellMinutes * MINUTE * random.between(0.7, 1.6)) }));
    // Beacons do not ping in step, so each runner's last signal is a little older than now.
    const late = random.between(5, quiet ? 60 : 100);
    const pinged = elapsed - (silentMinutes && !quiet ? silentMinutes * MINUTE : late);
    const stopped = quiet ? 0 : (stoppedMinutes ?? 0) * MINUTE;
    const flatKmh = r.at ? flatSpeedFor(placed[r.at], { profile, stops, until: pinged - stopped }) : r.flatKmh;
    return { ...r, ...(!quiet && { ...(silentMinutes && { silentMinutes }), ...(stoppedMinutes && { stoppedMinutes }), ...(lost && { lost }) }), index, stops, flatKmh, pinged, stopped, battery: Math.round(random.between(38, 91)), pulse: random.next() };
  });
}
export const heartRate = (pulse: number, resting: boolean) => Math.round(resting ? 92 + pulse * 20 : 128 + pulse * 40);
