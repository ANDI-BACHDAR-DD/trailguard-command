import type { Profile } from "../geo/course";
import { distance3d } from "../geo/distance";
import { flatMetres } from "../geo/effort";

/** One received position, already matched to the course. Times in milliseconds. */
export type Fix = { at: number; lat: number; lng: number; distance: number; offset: number; offCourse: boolean; elevation: number; stationId: string | null };
export type StationInfo = { id: string; kind: "AID_STATION" | "FINISH"; name: string; sequence: number; distance: number; cutoff: number };
export type Visit = { stationId: string; inAt: number; outAt: number | null };
export type Stay = { lat: number; lng: number; since: number };
export type Journey = { at: number; distance: number; stay: Stay | null; visits: readonly Visit[] };

/** 75 m in 15 minutes is 0.3 km/h. Measuring how long someone stays in one place ignores GPS jitter, which measuring speed does not. */
const STAY_RADIUS_M = 75;
const metresApart = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => distance3d([a.lng, a.lat, 0], [b.lng, b.lat, 0]);

/**
 * Carries a runner forward over new positions: where they are staying, and which aid stations they entered, left or
 * passed. A station passed between two signals is logged at the time its share of the effort puts them there.
 * Pure, so every rule can be tested without a database.
 */
export function advance(journey: Journey, fixes: readonly Fix[], stations: readonly StationInfo[], profile: Profile): Journey {
  let { at, distance, stay } = journey;
  const visits = new Map(journey.visits.map((v) => [v.stationId, { ...v }]));
  for (const fix of fixes) {
    // A rest at an aid station is not lying on the trail, even when the way out leads back past the way in.
    const leftStation = !fix.stationId && [...visits.values()].some((v) => v.outAt === null);
    if (!stay || leftStation || metresApart(stay, fix) > STAY_RADIUS_M) stay = { lat: fix.lat, lng: fix.lng, since: fix.at };

    for (const s of stations) {
      if (s.id === fix.stationId || visits.has(s.id) || s.distance <= distance || s.distance > fix.distance) continue;
      const share = flatMetres(profile, distance, s.distance) / flatMetres(profile, distance, fix.distance);
      const passed = Math.round(at + share * (fix.at - at));
      visits.set(s.id, { stationId: s.id, inAt: passed, outAt: passed });
    }
    for (const visit of visits.values()) if (visit.outAt === null && visit.stationId !== fix.stationId) visit.outAt = fix.at;
    if (fix.stationId) {
      const visit = visits.get(fix.stationId);
      // Stepping outside the fence for a moment does not end a stop.
      if (visit) visit.outAt = null;
      else visits.set(fix.stationId, { stationId: fix.stationId, inAt: fix.at, outAt: null });
    }
    ({ at, distance } = fix);
  }
  return { at, distance, stay, visits: [...visits.values()] };
}

/** The first station still ahead that this runner has not been to. */
export const nextStation = (journey: Pick<Journey, "distance" | "visits">, stations: readonly StationInfo[]): StationInfo | null =>
  stations.find((s) => s.distance > journey.distance && !journey.visits.some((v) => v.stationId === s.id)) ?? null;
