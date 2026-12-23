import "server-only";
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { asUser } from "../db/client";
import { aidStations, checkpointLogs, events, incidents, raceRoutes, runners, sarUnits, signalGaps, telemetryPoints } from "../db/schema";
import { AppError } from "../errors";
import { routeVertices } from "./rescue";
import { silentMinutes } from "./silence";

const TRACK_MS = 3 * 3_600_000;
const xy = (column: string) => ({ lat: sql<number | null>`extensions.st_y(${sql.raw(column)})`, lng: sql<number | null>`extensions.st_x(${sql.raw(column)})` });

/** What stays the same while the command center is open: the course and its stations. */
export async function loadCourse(userId: string, eventId: string) {
  return asUser(userId, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, eventId));
    if (!event || !route) return null;
    const stations = await tx.select({ id: aidStations.id, kind: aidStations.kind, name: aidStations.name, sequence: aidStations.sequenceOrder, distance: aidStations.distanceFromStartM, elevation: aidStations.elevationM, radius: aidStations.geofenceRadiusM, cutoff: aidStations.cotTime,
      lat: sql<number>`extensions.st_y(location_geom)`, lng: sql<number>`extensions.st_x(location_geom)` }).from(aidStations).where(eq(aidStations.eventId, eventId)).orderBy(asc(aidStations.sequenceOrder));
    return {
      event: { id: event.id, title: event.title, timeZone: event.timeZone, start: event.startTime.toISOString(), isDemo: event.isDemo },
      route: { total: route.totalDistanceM, attribution: route.attribution, profile: route.elevationProfile, vertices: await routeVertices(tx, route.id) },
      stations: stations.map((s) => ({ ...s, cutoff: s.cutoff.toISOString() })),
    };
  });
}
export type Course = NonNullable<Awaited<ReturnType<typeof loadCourse>>>;

/** What the command center asks for every few seconds. No medical columns: those are read one runner at a time, below. */
export async function loadLive(userId: string, eventId: string) {
  const live = await asUser(userId, async (tx) => {
    const [event] = await tx.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (!event) return null;
    const field = await tx.select({
      id: runners.id, bib: runners.bibNumber, name: runners.fullName, status: runners.status, distance: runners.distanceAlongRouteM, elevation: runners.currentElevationM, pace: runners.gapPaceMinPerKm,
      cutoff: runners.projectedNextCotStatus, eta: runners.nextStationEta, battery: runners.batteryPct, heart: runners.heartRate, seen: runners.lastSeenAt, ...xy("runners.last_position_geom"),
    }).from(runners).where(eq(runners.eventId, eventId)).orderBy(desc(runners.distanceAlongRouteM), asc(runners.bibNumber));
    const alerts = await tx.select({ id: incidents.id, runnerId: incidents.runnerId, type: incidents.type, severity: incidents.severity, description: incidents.description, status: incidents.status, at: incidents.createdAt, unit: sarUnits.callsign, eta: incidents.arrivalEta, ...xy("incidents.incident_geom") })
      .from(incidents).leftJoin(sarUnits, eq(sarUnits.id, incidents.assignedSarId)).where(and(eq(incidents.eventId, eventId), sql`${incidents.status} <> 'RESOLVED'`)).orderBy(asc(incidents.severity), desc(incidents.createdAt)).limit(100);
    const units = await tx.select({ id: sarUnits.id, callsign: sarUnits.callsign, type: sarUnits.unitType, status: sarUnits.status, distance: sarUnits.currentDistanceM, ...xy("sar_units.current_geom") }).from(sarUnits).where(eq(sarUnits.eventId, eventId)).orderBy(asc(sarUnits.callsign));
    const gaps = await tx.select({ id: signalGaps.id, runnerId: signalGaps.runnerId, from: signalGaps.fromM, to: signalGaps.toM, confidence: signalGaps.confidence }).from(signalGaps).where(eq(signalGaps.eventId, eventId)).orderBy(desc(signalGaps.endedAt)).limit(60);
    return { field, alerts, units, gaps };
  });
  if (!live) throw new AppError(404, "NOT_FOUND", "This race does not exist any more.");
  const silent = silentMinutes(live.field);
  return {
    runners: live.field.map((r) => ({ ...r, eta: r.eta?.toISOString() ?? null, seen: r.seen?.toISOString() ?? null, silent: silent.get(r.id) ?? null })),
    alerts: live.alerts.map((a) => ({ ...a, at: a.at.toISOString(), eta: a.eta?.toISOString() ?? null })),
    units: live.units, gaps: live.gaps,
  };
}
export type Live = Awaited<ReturnType<typeof loadLive>>;

const noRunner = () => new AppError(404, "NOT_FOUND", "This runner is not in the race any more.");

/** One runner's last three hours: every point, recorded or reconstructed, and their check-ins. */
export async function loadTrack(userId: string, eventId: string, runnerId: string) {
  return asUser(userId, async (tx) => {
    const [runner] = await tx.select({ seen: runners.lastSeenAt }).from(runners).where(and(eq(runners.id, runnerId), eq(runners.eventId, eventId)));
    if (!runner) throw noRunner();
    const since = new Date((runner.seen?.getTime() ?? 0) - TRACK_MS);
    const points = await tx.select({ guessed: telemetryPoints.isInterpolated, ...xy("telemetry_points.point_geom") }).from(telemetryPoints).where(and(eq(telemetryPoints.runnerId, runnerId), gte(telemetryPoints.recordedAt, since))).orderBy(asc(telemetryPoints.recordedAt)).limit(5000);
    const visits = await tx.select({ stationId: checkpointLogs.aidStationId, in: checkpointLogs.inTime, dwell: checkpointLogs.dwellSeconds }).from(checkpointLogs).where(eq(checkpointLogs.runnerId, runnerId)).orderBy(asc(checkpointLogs.inTime));
    return { points: points.map((p) => [p.lng!, p.lat!, p.guessed] as const), visits: visits.map((v) => ({ ...v, in: v.in.toISOString() })) };
  });
}
export type Track = Awaited<ReturnType<typeof loadTrack>>;

/** The medical handoff card. The only place that reads these four columns, and it is asked for one runner at a time. */
export async function loadMedical(userId: string, eventId: string, runnerId: string) {
  const [card] = await asUser(userId, (tx) => tx.select({ blood: runners.bloodType, allergies: runners.allergies, contact: runners.emergencyContactName, phone: runners.emergencyContactPhone }).from(runners).where(and(eq(runners.id, runnerId), eq(runners.eventId, eventId))));
  if (!card) throw noRunner();
  return card;
}
export type Medical = Awaited<ReturnType<typeof loadMedical>>;
