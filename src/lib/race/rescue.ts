import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { asUser, type Tx } from "../db/client";
import { events, incidents, raceRoutes, sarUnits } from "../db/schema";
import { AppError } from "../errors";
import { buildNetwork, quickestWay, type Network, type Vertex, type Way } from "../geo/network";

type UnitType = (typeof sarUnits.$inferSelect)["unitType"];
/**
 * How fast each kind of unit covers flat ground, before the slope is taken into account. Medics carry a pack, an
 * evacuation team carries a stretcher. Cautious on purpose: a promise that is kept early does no harm.
 */
const FLAT_KMH: Record<UnitType, number> = { MEDIC: 6.5, SWEEPER: 5.5, EVAC_TEAM: 4.5 };
const OFF_TRAIL_KMH = 1.5;
const OFFERED = 2;
export const paceOf = (type: UnitType) => ({ flatKmh: FLAT_KMH[type], offTrailKmh: OFF_TRAIL_KMH });

/** Course vertices by route. A route never changes, so nothing here can go stale. Callers check access first. */
const networks = new Map<string, Network>();
export async function routeVertices(tx: Tx, routeId: string): Promise<Vertex[]> {
  const [row] = await tx.execute<{ v: Vertex[] | null }>(sql`select trailguard.route_vertices(${routeId}) as v`);
  if (!row?.v) throw new AppError(404, "NO_COURSE", "This race has no course any more. Load the page again.");
  return row.v;
}
export async function networkOf(tx: Tx, routeId: string): Promise<Network> {
  const known = networks.get(routeId);
  if (known) return known;
  const net = buildNetwork(await routeVertices(tx, routeId));
  if (networks.size >= 20) networks.clear();
  networks.set(routeId, net);
  return net;
}

export type Intercept = { unitId: string; callsign: string; type: UnitType } & Way;

const gone = () => new AppError(404, "NOT_FOUND", "This alert does not exist any more. It may have been closed.");
const place = (column: string) => ({ lat: sql<number>`extensions.st_y(${sql.raw(column)})`, lng: sql<number>`extensions.st_x(${sql.raw(column)})` });

async function find(tx: Tx, incidentId: string) {
  const [incident] = await tx.select({ id: incidents.id, eventId: incidents.eventId, status: incidents.status, unitId: incidents.assignedSarId, routeId: raceRoutes.id, clock: events.simClock, ...place("incidents.incident_geom") })
    .from(incidents).innerJoin(raceRoutes, eq(raceRoutes.eventId, incidents.eventId)).innerJoin(events, eq(events.id, incidents.eventId)).where(eq(incidents.id, incidentId));
  if (!incident || incident.status === "RESOLVED") throw gone();
  return incident;
}
const unitsOf = (tx: Tx, eventId: string) => tx.select({ unitId: sarUnits.id, callsign: sarUnits.callsign, type: sarUnits.unitType, status: sarUnits.status, ...place("sar_units.current_geom") }).from(sarUnits).where(eq(sarUnits.eventId, eventId)).orderBy(asc(sarUnits.callsign));

/**
 * F-09. The units that can be at an alert first, by walking time along the trail and not by distance on the map: the
 * unit on the other side of the ridge looks close and is not. Once one is on its way, only that one is returned.
 */
export async function intercepts(userId: string, incidentId: string): Promise<{ options: Intercept[]; busy: number; dispatched: boolean }> {
  return asUser(userId, async (tx) => {
    const incident = await find(tx, incidentId);
    const units = await unitsOf(tx, incident.eventId);
    const dispatched = incident.status === "DISPATCHED";
    const net = await networkOf(tx, incident.routeId);
    const options = units.filter((u) => (dispatched ? u.unitId === incident.unitId : u.status === "AVAILABLE"))
      .map(({ unitId, callsign, type, lat, lng }) => ({ unitId, callsign, type, ...quickestWay(net, { lat, lng }, incident, paceOf(type)) }))
      .sort((a, b) => a.seconds - b.seconds).slice(0, OFFERED);
    return { options, busy: units.filter((u) => u.status === "DISPATCHED").length, dispatched };
  });
}

/** Sends a unit. The arrival time is worked out here again: the one on the screen may be minutes old. */
export async function dispatch(userId: string, incidentId: string, unitId: string): Promise<{ callsign: string; eta: Date }> {
  try {
    return await asUser(userId, async (tx) => {
      const incident = await find(tx, incidentId);
      if (incident.status === "DISPATCHED") throw new AppError(409, "ALREADY_SENT", "A unit is already on its way to this alert.");
      const unit = (await unitsOf(tx, incident.eventId)).find((u) => u.unitId === unitId);
      if (!unit) throw new AppError(404, "NOT_FOUND", "This unit does not exist any more. Load the page again.");
      if (unit.status !== "AVAILABLE") throw new AppError(409, "UNIT_BUSY", `${unit.callsign} is on its way to another alert.`);
      const way = quickestWay(await networkOf(tx, incident.routeId), unit, incident, paceOf(unit.type));
      // In a simulated race its own clock counts.
      const sentAt = incident.clock ?? new Date();
      const eta = new Date(sentAt.getTime() + way.seconds * 1000);
      const sent = await tx.update(incidents).set({ status: "DISPATCHED", assignedSarId: unitId, dispatchedAt: sentAt, arrivalEta: eta })
        .where(and(eq(incidents.id, incidentId), eq(incidents.status, "OPEN"))).returning({ id: incidents.id });
      if (!sent.length) throw new AppError(409, "ALREADY_SENT", "This alert was changed by someone else a moment ago.");
      return { callsign: unit.callsign, eta };
    });
  } catch (error) {
    // Two people picked the same unit at once. The unique index let one of them through.
    const cause = (error as { cause?: { code?: string } }).cause ?? (error as { code?: string });
    if (cause?.code === "23505") throw new AppError(409, "UNIT_BUSY", "This unit was sent to another alert a moment ago.");
    throw error;
  }
}

/** Calls the unit back. The alert is open again and needs someone else. */
export async function recall(userId: string, incidentId: string) {
  const done = await asUser(userId, (tx) => tx.update(incidents).set({ status: "OPEN", assignedSarId: null, dispatchedAt: null, arrivalEta: null })
    .where(and(eq(incidents.id, incidentId), eq(incidents.status, "DISPATCHED"))).returning({ id: incidents.id }));
  if (!done.length) throw new AppError(409, "NOT_SENT", "No unit is on its way to this alert.");
}
