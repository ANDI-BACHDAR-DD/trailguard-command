import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { asServer, asUser, type Tx } from "../db/client";
import { events, incidents, profiles, raceRoutes, sarUnits } from "../db/schema";
import { AppError } from "../errors";
import { placeOn, quickestWay } from "../geo/network";
import { networkOf, paceOf } from "../race/rescue";
import { loadContext } from "../telemetry/context";
import { ingest } from "../telemetry/ingest";
import { readPackets } from "../telemetry/packet";
import { planField } from "./plan";
import { rebuildRace } from "./seed";
import { LENGTH_MS, simulationOf } from "./simulation";
import { signalsAt, STORY, stormyWeather } from "./story";

/** Someone else moved the race a moment ago: nothing to do. */
const LEAST_WAIT_MS = 2000;
/** The longest step. Under the three minutes that make a dead zone, or a slow browser would lose the whole field. */
const LONGEST_STEP_MS = 110_000;
/** Without anyone watching for this long, a simulation may be started over by the next visitor. */
const ABANDONED_MS = 30_000;
/** Runners handled at the same time. One connection holds the race, the pool has five. */
const LANES = 4;
/** Races moved on by this server right now. Each holds a connection, and the ingestion must always find a free one. */
let busy = 0;
const MOST_AT_ONCE = 2;

/** The race, if this person may simulate it. Only example races: a real one must never hold invented positions. */
async function exampleOf(userId: string, eventId: string) {
  const [event] = await asUser(userId, (tx) => tx.select().from(events).where(eq(events.id, eventId)));
  if (!event) throw new AppError(404, "NOT_FOUND", "This race does not exist any more. Load the page again.");
  if (!event.isDemo) throw new AppError(403, "NOT_AN_EXAMPLE", "Only the example race can be simulated.");
  return event;
}

/** Starts the story from the beginning, unless it is running already: then whoever pressed the button joins it. */
export async function startSimulation(userId: string, eventId: string): Promise<{ joined: boolean }> {
  const { slug } = await exampleOf(userId, eventId);
  return asServer(async (tx) => {
    // The same lock that rebuilding the demo takes, so two people pressing at once start one race.
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, userId)).for("update");
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    if (event && simulationOf(event)?.running && Date.now() - event.simTickedAt!.getTime() < ABANDONED_MS) return { joined: true };
    // It plays in the recent past and ends at about now, so no signal ever lies in the future.
    await rebuildRace(tx, { ownerId: userId, id: eventId, slug, now: new Date(Date.now() - LENGTH_MS - 5 * 60_000), simulated: true });
    return { joined: false };
  });
}

/** Back to the standing demo race. */
export async function stopSimulation(userId: string, eventId: string) {
  const { slug } = await exampleOf(userId, eventId);
  await asServer(async (tx) => {
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, userId)).for("update");
    await rebuildRace(tx, { ownerId: userId, id: eventId, slug, now: new Date(), simulated: false });
  });
}

/**
 * Moves the simulated race on. Every open command center asks for this every few seconds and whoever comes first does it,
 * so there is no process to keep alive and nobody owns the simulation. The race row is locked for the whole step: a
 * second request leaves at once. The invented signals go through the same ingestion as real ones, and everything seen
 * afterwards (the reconstruction, the alerts, the projections) is what the system made of them.
 */
export async function advanceSimulation(userId: string, eventId: string): Promise<{ moved: boolean }> {
  await exampleOf(userId, eventId);
  if (busy >= MOST_AT_ONCE) return { moved: false };
  busy++;
  try {
    return await asServer((tx) => step(tx, eventId));
  } finally {
    busy--;
  }
}

async function step(tx: Tx, eventId: string): Promise<{ moved: boolean }> {
  // Not a full row lock: that would block the ingestion's foreign keys, which only need the id to stay.
  const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for("no key update", { skipLocked: true });
  if (!event?.simFrom || !event.simClock || !simulationOf(event)?.running) return { moved: false };
  const waited = Date.now() - event.simTickedAt!.getTime();
  if (waited < LEAST_WAIT_MS) return { moved: false };

  const from = event.simFrom.getTime();
  const before = event.simClock.getTime();
  const by = Math.min(waited * STORY.speed, LONGEST_STEP_MS, from + LENGTH_MS - before);
  const clock = before + by;
  const race = await loadContext(eventId, clock);
  const field = planField(race.profile, STORY.hours * 3600, true);
  const signals = signalsAt(race.profile, field, (clock - from) / 60_000, (before - from) / 60_000);
  const { packets } = readPackets({ packets: signals.map((s) => ({ bib_number: s.bib, lat: s.lat, lng: s.lng, elevation_m: s.elevation, heart_rate: s.heart, battery_pct: s.battery, recorded_at: new Date(clock).toISOString(), is_sos: s.sos })) });
  const weather = stormyWeather(race.places, new Date(clock));
  const sender = { keyId: "simulator", eventId, runner: null };
  await Promise.all(Array.from({ length: LANES }, (_, lane) => ingest(sender, packets.filter((_p, i) => i % LANES === lane), clock, { weather })));
  await moveUnits(tx, eventId, by / 1000, new Date(clock));
  await tx.update(events).set({ simClock: new Date(clock), simTickedAt: new Date() }).where(eq(events.id, eventId));
  return { moved: true };
}

/** Units on their way walk the route they were sent on, at the pace their arrival time was worked out with. */
async function moveUnits(tx: Tx, eventId: string, seconds: number, clock: Date) {
  const at = (column: string) => ({ lat: sql<number>`extensions.st_y(${sql.raw(column)})`, lng: sql<number>`extensions.st_x(${sql.raw(column)})` });
  const sent = await tx.select({ unitId: sarUnits.id, type: sarUnits.unitType, routeId: raceRoutes.id, from: at("sar_units.current_geom"), to: at("incidents.incident_geom") })
    .from(incidents).innerJoin(sarUnits, eq(sarUnits.id, incidents.assignedSarId)).innerJoin(raceRoutes, eq(raceRoutes.eventId, incidents.eventId))
    .where(and(eq(incidents.eventId, eventId), eq(incidents.status, "DISPATCHED")));
  for (const { unitId, type, routeId, from, to } of sent) {
    const place = placeOn(quickestWay(await networkOf(tx, routeId), from, to, paceOf(type)), seconds);
    await tx.execute(sql`
      update trailguard.sar_units set current_distance_m = ${place.m}, updated_at = ${clock.toISOString()},
        current_geom = extensions.st_setsrid(extensions.st_makepoint(${place.lng}, ${place.lat}, extensions.st_z(trailguard.point_at(${routeId}, ${place.m}))), 4326)
      where id = ${unitId}`);
  }
}
