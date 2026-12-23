import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "../db/client";

export type LngLatEle = readonly [lng: number, lat: number, ele: number];

/** A course as PostGIS reads it. The coordinates travel as one bound parameter, never as SQL text. */
export function lineStringZ(points: readonly LngLatEle[]): SQL {
  return sql`extensions.st_geomfromgeojson(${JSON.stringify({ type: "LineString", coordinates: points })}::text)`;
}

export type RoutePosition = { distanceM: number; offsetM: number; isOffCourse: boolean; elevationM: number };

/** Where a GPS position is on the course. Give a window (metres from the start) when the runner's earlier position is known. */
export async function locateOnRoute(tx: Tx, routeId: string, at: { lat: number; lng: number }, window?: { from: number; to: number }): Promise<RoutePosition | null> {
  const rows = await tx.execute<RoutePosition>(sql`
    select distance_m as "distanceM", offset_m as "offsetM", is_off_course as "isOffCourse", elevation_m as "elevationM"
    from trailguard.locate_on_route(${routeId}, ${at.lng}, ${at.lat}, ${window?.from ?? null}, ${window?.to ?? null})`);
  return rows[0] ?? null;
}

export type StationHit = { id: string; name: string; sequenceOrder: number; awayM: number };

export async function stationAt(tx: Tx, eventId: string, at: { lat: number; lng: number }, nearM?: number): Promise<StationHit | null> {
  const rows = await tx.execute<StationHit>(sql`
    select id, name, sequence_order as "sequenceOrder", away_m as "awayM" from trailguard.station_at(${eventId}, ${at.lng}, ${at.lat}, ${nearM ?? null})`);
  return rows[0] ?? null;
}
