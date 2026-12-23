import "server-only";
import { asc, count, desc, eq, sql } from "drizzle-orm";
import { asUser } from "../db/client";
import { aidStations, checkpointLogs, events, incidents, raceRoutes, runners, sarUnits, telemetryPoints } from "../db/schema";

/**
 * Everything the race overview shows, read in one transaction so the numbers belong to the same moment.
 * Null when this person has no race yet. Medical columns are not selected: the overview does not show them.
 */
export async function loadOverview(userId: string) {
  return asUser(userId, async (tx) => {
    const [event] = await tx.select().from(events).orderBy(desc(events.startTime)).limit(1);
    if (!event) return null;
    const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, event.id));
    if (!route) return null;
    const stations = await tx.select({
      id: aidStations.id, kind: aidStations.kind, name: aidStations.name, sequence: aidStations.sequenceOrder, distance: aidStations.distanceFromStartM,
      elevation: aidStations.elevationM, cutoff: aidStations.cotTime, gear: aidStations.gearNote,
      passed: sql<number>`count(${checkpointLogs.id})::int`,
    }).from(aidStations).leftJoin(checkpointLogs, eq(checkpointLogs.aidStationId, aidStations.id)).where(eq(aidStations.eventId, event.id)).groupBy(aidStations.id).orderBy(asc(aidStations.sequenceOrder));
    const field = await tx.select({
      id: runners.id, bib: runners.bibNumber, name: runners.fullName, gender: runners.gender, nationality: runners.nationality, status: runners.status,
      distance: runners.distanceAlongRouteM, elevation: runners.currentElevationM, pace: runners.gapPaceMinPerKm, cutoff: runners.projectedNextCotStatus, battery: runners.batteryPct, seen: runners.lastSeenAt,
    }).from(runners).where(eq(runners.eventId, event.id)).orderBy(desc(runners.distanceAlongRouteM), asc(runners.bibNumber));
    const units = await tx.select({ id: sarUnits.id, callsign: sarUnits.callsign, type: sarUnits.unitType, status: sarUnits.status, distance: sarUnits.currentDistanceM })
      .from(sarUnits).where(eq(sarUnits.eventId, event.id)).orderBy(asc(sarUnits.callsign));
    const alerts = await tx.select({ id: incidents.id, type: incidents.type, severity: incidents.severity, description: incidents.description, status: incidents.status, createdAt: incidents.createdAt, bib: runners.bibNumber, name: runners.fullName, unit: sarUnits.callsign })
      .from(incidents).innerJoin(runners, eq(runners.id, incidents.runnerId)).leftJoin(sarUnits, eq(sarUnits.id, incidents.assignedSarId))
      .where(eq(incidents.eventId, event.id)).orderBy(sql`${incidents.status} = 'RESOLVED'`, asc(incidents.severity), desc(incidents.createdAt));
    const [points] = await tx.select({ n: count() }).from(telemetryPoints).where(eq(telemetryPoints.eventId, event.id));
    return { event, route, stations, runners: field, units, alerts, points: points?.n ?? 0 };
  });
}
export type Overview = NonNullable<Awaited<ReturnType<typeof loadOverview>>>;
export type OverviewRunner = Overview["runners"][number];
export type OverviewStation = Overview["stations"][number];
