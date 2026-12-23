import "server-only";
import { asc, count, desc, eq, sql } from "drizzle-orm";
import { asUser } from "../db/client";
import { aidStations, checkpointLogs, events, incidents, raceRoutes, runners, sarUnits, signalGaps, telemetryPoints } from "../db/schema";
import type { WeatherPlace } from "../risk/weather";

/**
 * Everything the race overview shows, read in one transaction so the numbers belong to the same moment. Without an id,
 * the race that started last. Null when this person has no such race. Medical columns are not selected: the overview
 * does not show them.
 */
export async function loadOverview(userId: string, eventId?: string) {
  return asUser(userId, async (tx) => {
    const races = await tx.select({ id: events.id, title: events.title }).from(events).orderBy(desc(events.startTime));
    const wanted = eventId ?? races[0]?.id;
    const [event] = wanted ? await tx.select().from(events).where(eq(events.id, wanted)) : [];
    if (!event) return null;
    const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, event.id));
    if (!route) return null;
    const stations = await tx.select({
      id: aidStations.id, kind: aidStations.kind, name: aidStations.name, sequence: aidStations.sequenceOrder, distance: aidStations.distanceFromStartM,
      elevation: aidStations.elevationM, cutoff: aidStations.cotTime, gear: aidStations.gearNote,
      lat: sql<number>`extensions.st_y(${sql.raw("aid_stations.location_geom")})`, lng: sql<number>`extensions.st_x(${sql.raw("aid_stations.location_geom")})`,
      passed: sql<number>`count(${checkpointLogs.id})::int`,
    }).from(aidStations).leftJoin(checkpointLogs, eq(checkpointLogs.aidStationId, aidStations.id)).where(eq(aidStations.eventId, event.id)).groupBy(aidStations.id).orderBy(asc(aidStations.sequenceOrder));
    const field = await tx.select({
      id: runners.id, bib: runners.bibNumber, name: runners.fullName, gender: runners.gender, nationality: runners.nationality, status: runners.status,
      distance: runners.distanceAlongRouteM, elevation: runners.currentElevationM, pace: runners.gapPaceMinPerKm, cutoff: runners.projectedNextCotStatus, eta: runners.nextStationEta, battery: runners.batteryPct, seen: runners.lastSeenAt,
    }).from(runners).where(eq(runners.eventId, event.id)).orderBy(desc(runners.distanceAlongRouteM), asc(runners.bibNumber));
    const units = await tx.select({ id: sarUnits.id, callsign: sarUnits.callsign, type: sarUnits.unitType, status: sarUnits.status, distance: sarUnits.currentDistanceM })
      .from(sarUnits).where(eq(sarUnits.eventId, event.id)).orderBy(asc(sarUnits.callsign));
    const alerts = await tx.select({ id: incidents.id, type: incidents.type, severity: incidents.severity, description: incidents.description, status: incidents.status, createdAt: incidents.createdAt, bib: runners.bibNumber, name: runners.fullName, unit: sarUnits.callsign })
      .from(incidents).innerJoin(runners, eq(runners.id, incidents.runnerId)).leftJoin(sarUnits, eq(sarUnits.id, incidents.assignedSarId))
      .where(eq(incidents.eventId, event.id)).orderBy(sql`${incidents.status} = 'RESOLVED'`, asc(incidents.severity), desc(incidents.createdAt)).limit(40);
    const gaps = await tx.select({ id: signalGaps.id, bib: runners.bibNumber, name: runners.fullName, start: signalGaps.startedAt, end: signalGaps.endedAt, from: signalGaps.fromM, to: signalGaps.toM, gain: signalGaps.gainM, confidence: signalGaps.confidence })
      .from(signalGaps).innerJoin(runners, eq(runners.id, signalGaps.runnerId)).where(eq(signalGaps.eventId, event.id)).orderBy(desc(signalGaps.endedAt)).limit(12);
    const [points] = await tx.select({ recorded: count(sql`case when not ${telemetryPoints.isInterpolated} then 1 end`), guessed: count(sql`case when ${telemetryPoints.isInterpolated} then 1 end`) }).from(telemetryPoints).where(eq(telemetryPoints.eventId, event.id));
    return { races, event, route, stations, runners: field, units, alerts, gaps, points: points ?? { recorded: 0, guessed: 0 } };
  });
}
export type Overview = NonNullable<Awaited<ReturnType<typeof loadOverview>>>;

/** Where to ask for weather: the highest point first, then every station. The same list the ingestion uses, so both share one cached answer. */
export function weatherPlaces({ route, stations }: Pick<Overview, "route" | "stations">): WeatherPlace[] {
  const top = route.elevationProfile.reduce((best, p) => (p.ele_m > best.ele_m ? p : best));
  return [{ name: "Highest point", lat: top.lat, lng: top.lng, elevation: top.ele_m }, ...stations.map(({ name, lat, lng, elevation }) => ({ name, lat, lng, elevation }))];
}
