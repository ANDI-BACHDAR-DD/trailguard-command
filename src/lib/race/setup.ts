import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { asUser, type Tx } from "../db/client";
import { aidStations, events, incidents, ingestKeys, raceRoutes, runners, sarUnits } from "../db/schema";
import { AppError } from "../errors";
import { lineStringZ, type LngLatEle } from "../geo/sql";
import { issueKey } from "../telemetry/keys";
import { MAX_RUNNERS, type RosterEntry } from "./roster";

const MAX_RACES = 10;
const MAX_STATIONS = 30;
const gone = (what: string) => new AppError(404, "NOT_FOUND", `This ${what} does not exist any more. Load the page again.`);

/** Everything the setup page shows. Row-level security makes another organizer's race look like one that does not exist. */
export async function loadSetup(userId: string, eventId: string) {
  return asUser(userId, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, eventId));
    if (!event || !route) return null;
    const stations = await tx.select().from(aidStations).where(eq(aidStations.eventId, eventId)).orderBy(asc(aidStations.sequenceOrder));
    const field = await tx.select({ id: runners.id, bib: runners.bibNumber, name: runners.fullName, status: runners.status, seen: runners.lastSeenAt, blood: runners.bloodType, contact: runners.emergencyContactName }).from(runners).where(eq(runners.eventId, eventId)).orderBy(asc(runners.bibNumber));
    const keys = await tx.select({ id: ingestKeys.id, runnerId: ingestKeys.runnerId, prefix: ingestKeys.keyPrefix, lastUsedAt: ingestKeys.lastUsedAt, createdAt: ingestKeys.createdAt }).from(ingestKeys).where(and(eq(ingestKeys.eventId, eventId), isNull(ingestKeys.revokedAt))).orderBy(desc(ingestKeys.createdAt));
    const units = await tx.select({ id: sarUnits.id, callsign: sarUnits.callsign, type: sarUnits.unitType, status: sarUnits.status, distance: sarUnits.currentDistanceM }).from(sarUnits).where(eq(sarUnits.eventId, eventId)).orderBy(asc(sarUnits.callsign));
    return { event, route, stations, runners: field, keys, units };
  });
}
export type Setup = NonNullable<Awaited<ReturnType<typeof loadSetup>>>;

const slugOf = (title: string) => title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "race";

/** A race with its course and its finish. PostGIS measures the course; if it cannot, nothing is kept. */
export async function createRace(userId: string, input: { title: string; location: string; timeZone: string; start: Date; limitHours: number; courseName: string; points: readonly LngLatEle[] }): Promise<string> {
  const id = crypto.randomUUID();
  await asUser(userId, async (tx) => {
    const [mine] = await tx.select({ n: count() }).from(events);
    if (mine!.n >= MAX_RACES) throw new AppError(409, "TOO_MANY_RACES", `You have ${MAX_RACES} races, which is the most one account can keep. Delete one first.`);
    // Six random characters, so two races with one name do not meet and an address cannot be guessed from a title.
    const slug = `${slugOf(input.title)}-${randomBytes(4).toString("hex").slice(0, 6)}`;
    // Named columns throughout this file: organizers have no right to the others, not even to their defaults.
    await tx.execute(sql`insert into trailguard.events (id, organizer_id, title, slug, location, time_zone, start_time) values (${id}, ${userId}, ${input.title}, ${slug}, ${input.location}, ${input.timeZone}, ${input.start.toISOString()})`);
    await tx.execute(sql`insert into trailguard.race_routes (event_id, name, attribution, route_geom) values (${id}, ${input.courseName}, '', ${lineStringZ(input.points)})`);
    await tx.execute(sql`
      insert into trailguard.aid_stations (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, cot_time, location_geom)
      select ${id}, 'FINISH', 'Finish', 1, r.total_distance_m, round(extensions.st_z(p.at)), ${input.start.toISOString()}::timestamptz + make_interval(secs => ${input.limitHours * 3600}), p.at
      from trailguard.race_routes r, lateral (select trailguard.point_at(r.id, r.total_distance_m) as at) p where r.event_id = ${id}`);
  });
  return id;
}

/** Numbers the stations again by distance. In two steps, because two stations may never hold one number, not even for a moment. */
async function renumber(tx: Tx, eventId: string) {
  await tx.execute(sql`update trailguard.aid_stations set sequence_order = sequence_order + 10000 where event_id = ${eventId}`);
  await tx.execute(sql`update trailguard.aid_stations s set sequence_order = n.n from (select id, row_number() over (order by distance_from_start_m) as n from trailguard.aid_stations where event_id = ${eventId}) n where n.id = s.id`);
}

export async function addStation(userId: string, eventId: string, input: { name: string; distance: number; closesAfterSeconds: number; radius: number; gear: string | null }) {
  await asUser(userId, async (tx) => {
    const [route] = await tx.select({ id: raceRoutes.id, total: raceRoutes.totalDistanceM, start: events.startTime }).from(raceRoutes).innerJoin(events, eq(events.id, raceRoutes.eventId)).where(eq(events.id, eventId));
    if (!route) throw gone("race");
    if (input.distance >= route.total) throw new AppError(422, "PAST_THE_END", "Invalid.", { fields: { km: `The course is ${(route.total / 1000).toFixed(1)} km long.` } });
    const stations = await tx.select({ distance: aidStations.distanceFromStartM, cutoff: aidStations.cotTime, name: aidStations.name }).from(aidStations).where(eq(aidStations.eventId, eventId)).orderBy(asc(aidStations.distanceFromStartM));
    if (stations.length >= MAX_STATIONS) throw new AppError(409, "TOO_MANY_STATIONS", `A race can have at most ${MAX_STATIONS} stations.`);
    const closes = new Date(route.start.getTime() + input.closesAfterSeconds * 1000);
    const [before, after] = [stations.findLast((s) => s.distance <= input.distance), stations.find((s) => s.distance > input.distance)];
    if (before && before.cutoff > closes) throw new AppError(422, "ORDER", "Invalid.", { fields: { closes: `${before.name} comes earlier and closes later than this.` } });
    if (after && after.cutoff < closes) throw new AppError(422, "ORDER", "Invalid.", { fields: { closes: `${after.name} comes later and closes earlier than this.` } });
    await tx.execute(sql`
      insert into trailguard.aid_stations (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, geofence_radius_m, cot_time, gear_note, location_geom)
      select ${eventId}, 'AID_STATION', ${input.name}, 9999, ${input.distance}, round(extensions.st_z(p.at)), ${input.radius}, ${closes.toISOString()}, ${input.gear}, p.at
      from (select trailguard.point_at(${route.id}, ${input.distance}) as at) p`);
    await renumber(tx, eventId);
  });
}

export async function removeStation(userId: string, eventId: string, stationId: string) {
  await asUser(userId, async (tx) => {
    const removed = await tx.delete(aidStations).where(and(eq(aidStations.id, stationId), eq(aidStations.eventId, eventId), eq(aidStations.kind, "AID_STATION"))).returning({ id: aidStations.id });
    if (!removed.length) throw gone("station");
    await renumber(tx, eventId);
  });
}

export async function addRunners(userId: string, eventId: string, entries: readonly RosterEntry[]): Promise<number> {
  return asUser(userId, async (tx) => {
    const known = await tx.select({ bib: runners.bibNumber }).from(runners).where(eq(runners.eventId, eventId));
    if (known.length + entries.length > MAX_RUNNERS) throw new AppError(409, "TOO_MANY_RUNNERS", `A race can have at most ${MAX_RUNNERS} runners.`);
    const taken = entries.filter((e) => known.some((k) => k.bib === e.bib)).map((e) => e.bib);
    if (taken.length) throw new AppError(409, "BIB_TAKEN", `Already in this race: ${taken.slice(0, 5).join(", ")}${taken.length > 5 ? " and more" : ""}. Nothing was added.`);
    const added = await tx.execute(sql`
      insert into trailguard.runners (event_id, bib_number, full_name, gender, nationality, blood_type, allergies, emergency_contact_name, emergency_contact_phone)
      select ${eventId}, r.bib, r.name, r.gender, r.nationality, r.blood, r.allergies, r.contact, r.phone
      from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as r (bib text, name text, gender text, nationality text, blood text, allergies text, contact text, phone text) returning 1`);
    return added.length;
  });
}

export async function removeRunner(userId: string, eventId: string, runnerId: string) {
  const removed = await asUser(userId, (tx) => tx.delete(runners).where(and(eq(runners.id, runnerId), eq(runners.eventId, eventId))).returning({ id: runners.id }));
  if (!removed.length) throw gone("runner");
}

/** Takes a runner out of the race. Their open alerts are closed with it, except a call for help. */
export async function withdrawRunner(userId: string, runnerId: string) {
  await asUser(userId, async (tx) => {
    const done = await tx.update(runners).set({ status: "DNF" }).where(and(eq(runners.id, runnerId), sql`${runners.status} not in ('DNF', 'FINISHED', 'SOS_EMERGENCY')`)).returning({ id: runners.id });
    if (!done.length) throw new AppError(409, "NOT_RACING", "This runner cannot be withdrawn right now. Close their SOS first if there is one.");
    await tx.update(incidents).set({ status: "RESOLVED", resolvedAt: sql`now()`, resolvedBy: userId }).where(and(eq(incidents.runnerId, runnerId), sql`${incidents.status} <> 'RESOLVED'`));
  });
}

/** F-09 comes later; closing an alert is needed as soon as alerts exist. The runner's status follows what is still open. */
export async function resolveIncident(userId: string, incidentId: string) {
  await asUser(userId, async (tx) => {
    const [closed] = await tx.update(incidents).set({ status: "RESOLVED", resolvedAt: sql`greatest(coalesce((select e.sim_clock from trailguard.events e where e.id = ${incidents.eventId}), now()), ${incidents.createdAt})`, resolvedBy: userId })
      .where(and(eq(incidents.id, incidentId), sql`${incidents.status} <> 'RESOLVED'`)).returning({ runnerId: incidents.runnerId, type: incidents.type });
    if (!closed) throw gone("alert");
    await tx.execute(sql`
      update trailguard.runners r set status = coalesce(
        (select i.type::text from trailguard.incidents i where i.runner_id = r.id and i.status <> 'RESOLVED' and i.type <> 'PROJECTED_COT_MISS'
          order by array_position(array['SOS_EMERGENCY', 'HYPOTHERMIA_RISK', 'OFF_COURSE', 'STATIONARY_DANGER'], i.type::text) limit 1),
        case when exists (select from trailguard.checkpoint_logs l join trailguard.aid_stations s on s.id = l.aid_station_id where l.runner_id = r.id and s.kind = 'FINISH') then 'FINISHED'
             when exists (select from trailguard.checkpoint_logs l where l.runner_id = r.id and l.out_time is null) then 'AT_AID_STATION' else 'RACING' end)::trailguard.runner_status
      where r.id = ${closed.runnerId} and r.status::text = ${closed.type}`);
  });
}

const MAX_UNITS = 30;
export async function addUnit(userId: string, eventId: string, input: { callsign: string; type: (typeof sarUnits.$inferSelect)["unitType"]; distance: number }) {
  await asUser(userId, async (tx) => {
    const [route] = await tx.select({ id: raceRoutes.id, total: raceRoutes.totalDistanceM }).from(raceRoutes).where(eq(raceRoutes.eventId, eventId));
    if (!route) throw gone("race");
    if (input.distance > route.total) throw new AppError(422, "PAST_THE_END", "Invalid.", { fields: { unitKm: `The course is ${(route.total / 1000).toFixed(1)} km long.` } });
    const units = await tx.select({ callsign: sarUnits.callsign }).from(sarUnits).where(eq(sarUnits.eventId, eventId));
    if (units.length >= MAX_UNITS) throw new AppError(409, "TOO_MANY_UNITS", `A race can have at most ${MAX_UNITS} rescue units.`);
    if (units.some((u) => u.callsign.toLowerCase() === input.callsign.toLowerCase())) throw new AppError(422, "TAKEN", "Invalid.", { fields: { callsign: "Another unit has this call sign." } });
    await tx.execute(sql`insert into trailguard.sar_units (event_id, callsign, unit_type, current_distance_m, current_geom) values (${eventId}, ${input.callsign}, ${input.type}, ${input.distance}, trailguard.point_at(${route.id}, ${input.distance}))`);
  });
}

export async function removeUnit(userId: string, eventId: string, unitId: string) {
  await asUser(userId, async (tx) => {
    // The record of who handled an alert has to stay readable after the race.
    const [used] = await tx.select({ n: count() }).from(incidents).where(eq(incidents.assignedSarId, unitId));
    if (used!.n) throw new AppError(409, "UNIT_USED", "This unit has been sent to an alert, so it stays in the record of this race.");
    const removed = await tx.delete(sarUnits).where(and(eq(sarUnits.id, unitId), eq(sarUnits.eventId, eventId))).returning({ id: sarUnits.id });
    if (!removed.length) throw gone("unit");
  });
}

/** A new link for a runner's beacon. The one before it stops working, so a lost phone can be shut out. */
export async function issueBeacon(userId: string, runnerId: string): Promise<{ bib: string; key: string }> {
  return asUser(userId, async (tx) => {
    const [runner] = await tx.select({ bib: runners.bibNumber, eventId: runners.eventId }).from(runners).where(eq(runners.id, runnerId));
    if (!runner) throw gone("runner");
    await tx.update(ingestKeys).set({ revokedAt: sql`now()` }).where(and(eq(ingestKeys.runnerId, runnerId), isNull(ingestKeys.revokedAt)));
    return { bib: runner.bib, key: await issueKey(tx, runner.eventId, runnerId) };
  });
}

export async function issueGateway(userId: string, eventId: string): Promise<string> {
  return asUser(userId, async (tx) => {
    const [event] = await tx.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (!event) throw gone("race");
    return issueKey(tx, eventId, null);
  });
}

export async function revokeKey(userId: string, keyId: string) {
  await asUser(userId, (tx) => tx.update(ingestKeys).set({ revokedAt: sql`now()` }).where(and(eq(ingestKeys.id, keyId), isNull(ingestKeys.revokedAt))));
}

/** Puts the race on its public page, or takes it off. */
export async function setPublic(userId: string, eventId: string, isPublic: boolean) {
  const changed = await asUser(userId, (tx) => tx.update(events).set({ isPublic }).where(eq(events.id, eventId)).returning({ id: events.id }));
  if (!changed.length) throw gone("race");
}

export async function deleteRace(userId: string, eventId: string) {
  const removed = await asUser(userId, (tx) => tx.delete(events).where(eq(events.id, eventId)).returning({ id: events.id }));
  if (!removed.length) throw gone("race");
}
