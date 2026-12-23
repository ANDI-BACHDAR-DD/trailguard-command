import "server-only";
import { eq, sql } from "drizzle-orm";
import { asPublic, asServer } from "../db/client";
import { profiles } from "../db/schema";
import { DEMO_EMAIL, DEMO_SLUG } from "../demo/data";
import { seedDemo } from "../demo/seed";
import { log } from "../log";
import type { Profile } from "../geo/course";
import type { Vertex } from "../geo/network";
import { rank } from "./standings";

/** Nobody may have logged in for days, and the example race would be long over by then. */
const DEMO_STALE_MINUTES = 6 * 60;
const FEED = 12;

export const SLUG = /^[a-z0-9-]{1,120}$/;

async function keepDemoFresh() {
  try {
    const [owner] = await asServer((tx) => tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.email, DEMO_EMAIL)));
    if (owner) await seedDemo({ ownerId: owner.id, olderThanMinutes: DEMO_STALE_MINUTES });
  } catch (error) {
    // An old race is still worth seeing.
    log("error", "public.refresh_failed", { error });
  }
}

/** The course of a race whose organizer made it public, or null: a private race looks like one that does not exist. */
export async function loadPublicRace(slug: string) {
  if (!SLUG.test(slug)) return null;
  if (slug === DEMO_SLUG) await keepDemoFresh();
  return asPublic(async (tx) => {
    const [race] = await tx.execute<{ id: string; title: string; location: string; timeZone: string; start: string; total: number; gain: number; attribution: string | null; profile: Profile; vertices: Vertex[] }>(sql`
      select r.id, r.title, r.location, r.time_zone as "timeZone", r.start_time as start, c.total_distance_m as total, c.elevation_gain_m as gain, c.attribution, c.elevation_profile as profile, c.vertices
      from trailguard.public_races r join trailguard.public_courses c on c.event_id = r.id where r.slug = ${slug}`);
    if (!race) return null;
    const stations = await tx.execute<{ id: string; kind: "AID_STATION" | "FINISH"; name: string; sequence: number; distance: number; elevation: number; radius: number; cutoff: string; lat: number; lng: number }>(sql`
      select id, kind, name, sequence_order as sequence, distance_from_start_m as distance, elevation_m as elevation, geofence_radius_m as radius, cot_time as cutoff, lat, lng
      from trailguard.public_stations where event_id = ${race.id} order by sequence_order`);
    return { slug, ...race, start: iso(race.start), stations: stations.map((s) => ({ ...s, cutoff: iso(s.cutoff) })) };
  });
}
export type PublicRace = NonNullable<Awaited<ReturnType<typeof loadPublicRace>>>;

/** What spectators' pages ask for again and again: how far everyone is, who is ahead of whom, and who came through where. */
export async function loadPublicLive(slug: string) {
  if (!SLUG.test(slug)) return null;
  return asPublic(async (tx) => {
    const [race] = await tx.execute<{ id: string; start: string; status: string; clock: string | null }>(sql`select id, start_time as start, status, clock from trailguard.public_races where slug = ${slug}`);
    if (!race) return null;
    const field = await tx.execute<{ id: string; bib: string; name: string; gender: "M" | "F" | null; nationality: string | null; status: PublicStatus; distance: number; seen: string | null; eta: string | null }>(sql`
      select id, bib_number as bib, full_name as name, gender, nationality, status, distance_along_route_m as distance, last_seen_at as seen, next_station_eta as eta from trailguard.public_runners where event_id = ${race.id}`);
    const checkins = await tx.execute<{ runnerId: string; stationId: string; kind: string; at: string }>(sql`
      select c.runner_id as "runnerId", c.aid_station_id as "stationId", s.kind, c.in_time as at from trailguard.public_checkins c join trailguard.public_stations s on s.id = c.aid_station_id where c.event_id = ${race.id} order by c.in_time desc`);
    const finished = new Map(checkins.filter((c) => c.kind === "FINISH").map((c) => [c.runnerId, iso(c.at)]));
    const visits = Map.groupBy(checkins, (c) => c.runnerId);
    return {
      start: iso(race.start), over: race.status === "COMPLETED", clock: race.clock && iso(race.clock),
      runners: rank(field.map((r) => ({
        ...r, seen: r.seen && iso(r.seen), eta: r.eta && iso(r.eta), finishedAt: finished.get(r.id) ?? null,
        visits: (visits.get(r.id) ?? []).map((v) => ({ stationId: v.stationId, at: iso(v.at) })).reverse(),
      }))),
      feed: checkins.slice(0, FEED).map(({ runnerId, stationId, at }) => ({ runnerId, stationId, at: iso(at) })),
    };
  });
}
export type PublicLive = NonNullable<Awaited<ReturnType<typeof loadPublicLive>>>;
export type PublicStatus = "RACING" | "AT_AID_STATION" | "FINISHED" | "DNF";

const iso = (at: string) => new Date(at).toISOString();
