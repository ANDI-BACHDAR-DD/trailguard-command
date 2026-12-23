import { positionAt } from "../beacon/practice";
import type { Profile } from "../geo/course";
import type { PlaceWeather, WeatherPlace } from "../risk/weather";
import { simulateRunner } from "../race/simulate";
import { heartRate, type RunnerPlan } from "./plan";

/** What happens in the simulated race, in race minutes after it begins. Written down once: the simulator, the page and the tests read it here. */
export const STORY = {
  /** Race hours already run when the simulation begins. */
  hours: 7,
  minutes: 75,
  /** Race seconds per second. */
  speed: 20,
  lost: { bib: "100K-007", from: 5, to: 30 },
  astray: { bib: "100K-014", from: 10, to: 62, metres: 85 },
  sos: { bib: "100K-021", at: 21 },
} as const;
export const SCENES = [
  { minute: STORY.lost.from, bib: STORY.lost.bib, title: "Dewi enters a dead zone", detail: "No signal from the valley for 25 minutes." },
  { minute: STORY.astray.from + 2, bib: STORY.astray.bib, title: "Reza leaves the trail in fog", detail: "Well off the course. Which unit gets there first?" },
  { minute: STORY.sos.at, bib: STORY.sos.bib, title: "Tobias sends an SOS", detail: "On the summit ridge, above 3,500 m." },
  { minute: STORY.lost.to, bib: STORY.lost.bib, title: "Dewi is back", detail: "Her way through the valley is worked out." },
] as const;

const MINUTE = 60;
export type Signal = { bib: string; lat: number; lng: number; elevation: number; battery: number; heart: number; sos: boolean };

/** Race seconds a runner has really been running, when something held them up. */
function running(plan: RunnerPlan, minute: number): number {
  const { astray, sos } = STORY;
  if (plan.bib === sos.bib) return Math.min(minute, sos.at);
  if (plan.bib === astray.bib && minute > astray.from) {
    // Searching for the trail in fog is slow.
    const searching = Math.min(minute, astray.to) - astray.from;
    return minute - searching * 0.75;
  }
  return minute;
}

/** How far off the trail someone is. It takes two minutes to stray and two to get back. */
function aside(plan: RunnerPlan, minute: number): number {
  const { from, to, metres, bib } = STORY.astray;
  if (plan.bib !== bib || minute <= from || minute >= to) return 0;
  return metres * Math.min(1, (minute - from) / 2, (to - minute) / 2);
}

/**
 * What the beacons send at one moment of the simulated race. A pure function of time: it does not matter how often it is
 * asked, or by whom, or whether someone looked away in between. `since` is the moment asked for before this one.
 */
export function signalsAt(profile: Profile, field: readonly RunnerPlan[], minute: number, since: number): Signal[] {
  const { lost, sos } = STORY;
  return field.flatMap((plan) => {
    if (plan.retiresAt !== undefined || (plan.bib === lost.bib && minute > lost.from && minute < lost.to)) return [];
    const { distance, resting, finishedAt } = simulateRunner({ profile, stops: plan.stops, flatKmh: plan.flatKmh, until: STORY.hours * 3600 + running(plan, minute) * MINUTE, fixEvery: Infinity });
    if (finishedAt !== null) return [];
    const still = resting || (plan.bib === sos.bib && minute > sos.at);
    // A receiver wanders by a few metres. Tied to the runner and the minute, so it is the same every time.
    const wander = 4 * Math.sin(plan.index * 7 + minute * 1.7);
    const at = positionAt(profile, distance, aside(plan, minute) + wander);
    return [{ bib: plan.bib, ...at, battery: Math.max(3, Math.round(plan.battery - minute / 9)), heart: heartRate(plan.pulse, still) + Math.round(3 * Math.sin(minute + plan.index)), sos: plan.bib === sos.bib && since < sos.at && minute >= sos.at }];
  });
}

/** Cold rain and wind on the summit. Fixed, or the same story would end differently on a sunny day. */
export function stormyWeather(places: readonly WeatherPlace[], at: Date): PlaceWeather[] {
  const top = Math.max(...places.map((p) => p.elevation));
  return places.map((p) => ({ ...p, temperatureC: Math.round((4 + (top - p.elevation) * 0.0065) * 10) / 10, windKmh: Math.round(8 + (20 * p.elevation) / top), precipitationMmH: 0.8, at: at.toISOString() }));
}
