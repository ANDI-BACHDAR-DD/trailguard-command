import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { asServer, type Tx } from "../db/client";
import { events, raceRoutes } from "../db/schema";
import { AppError } from "../errors";
import type { Profile } from "../geo/course";
import type { WeatherPlace } from "../risk/weather";
import type { StationInfo } from "./journey";

export type RaceContext = {
  eventId: string; title: string; timeZone: string; start: number; isDemo: boolean; simulated: boolean; status: "UPCOMING" | "LIVE" | "COMPLETED";
  routeId: string; profile: Profile; stations: StationInfo[]; places: WeatherPlace[];
};

// A course is replaced under a new id, never edited, so its profile (100 kB) can be kept.
const profiles = new Map<string, Profile>();

async function profileFor(tx: Tx, routeId: string): Promise<Profile> {
  const known = profiles.get(routeId);
  if (known) return known;
  const [row] = await tx.select({ profile: raceRoutes.elevationProfile }).from(raceRoutes).where(eq(raceRoutes.id, routeId));
  if (profiles.size >= 20) profiles.clear();
  profiles.set(routeId, row!.profile);
  return row!.profile;
}

/** What is needed to judge positions in one race. Starts the race when its start time has passed. */
export async function loadContext(eventId: string, now: number): Promise<RaceContext> {
  return asServer(async (tx) => {
    const [event] = await tx.select({ event: events, routeId: raceRoutes.id }).from(events).innerJoin(raceRoutes, eq(raceRoutes.eventId, events.id)).where(eq(events.id, eventId));
    if (!event) throw new AppError(409, "NO_COURSE", "This race has no course yet, so positions cannot be placed.");
    let { status } = event.event;
    if (status === "UPCOMING" && event.event.startTime.getTime() <= now) {
      await tx.update(events).set({ status: "LIVE" }).where(eq(events.id, eventId));
      status = "LIVE";
    }
    const rows = await tx.execute<{ id: string; kind: StationInfo["kind"]; name: string; sequence: number; distance: number; cutoff: string; lat: number; lng: number; elevation: number }>(sql`
      select id, kind, name, sequence_order as sequence, distance_from_start_m as distance, cot_time as cutoff,
        extensions.st_y(location_geom) as lat, extensions.st_x(location_geom) as lng, elevation_m as elevation
      from trailguard.aid_stations where event_id = ${eventId} order by ${asc(sql`distance_from_start_m`)}`);
    const profile = await profileFor(tx, event.routeId);
    const top = profile.reduce((best, p) => (p.ele_m > best.ele_m ? p : best));
    return {
      eventId, title: event.event.title, timeZone: event.event.timeZone, start: event.event.startTime.getTime(), isDemo: event.event.isDemo, simulated: event.event.simClock !== null, status, routeId: event.routeId, profile,
      stations: rows.map((s) => ({ id: s.id, kind: s.kind, name: s.name, sequence: s.sequence, distance: s.distance, cutoff: new Date(s.cutoff).getTime() })),
      places: [{ name: "Highest point", lat: top.lat, lng: top.lng, elevation: top.ele_m }, ...rows.map(({ name, lat, lng, elevation }) => ({ name, lat, lng, elevation }))],
    };
  });
}
