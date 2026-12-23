import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import type { Profile } from "../geo/course";
import { reconstructGap } from "./atgi";

/**
 * Rebuilds the reconstructed stretches of a runner between two real points in time. Whatever was guessed there before is
 * thrown away first, so when a beacon delivers late what it recorded in the dead zone, the recording replaces the guess.
 * Returns how many stretches there are now.
 */
export async function rebuildGaps(tx: Tx, runner: { id: string; eventId: string }, route: { id: string; profile: Profile }, usualFlatKmh: number | null, span: { from: number; to: number }): Promise<number> {
  const [from, to] = [new Date(span.from).toISOString(), new Date(span.to).toISOString()];
  await tx.execute(sql`delete from trailguard.telemetry_points where runner_id = ${runner.id} and is_interpolated and recorded_at > ${from} and recorded_at < ${to}`);
  await tx.execute(sql`delete from trailguard.signal_gaps where runner_id = ${runner.id} and started_at >= ${from} and ended_at <= ${to}`);
  // Only neighbours far enough apart in time come back, however many points the span holds.
  const pairs = await tx.execute<{ a: string; b: string; from: number; to: number }>(sql`
    select a, b, "from", "to" from (
      select recorded_at as b, lag(recorded_at) over w as a, distance_m as "to", lag(distance_m) over w as "from"
      from trailguard.telemetry_points where runner_id = ${runner.id} and not is_interpolated and distance_m is not null and recorded_at between ${from} and ${to}
      window w as (order by recorded_at)
    ) p where b - a > interval '180 seconds' order by b`);
  const gaps = pairs.flatMap((p) => {
    const [start, end] = [{ at: new Date(p.a).getTime(), distance: p.from }, { at: new Date(p.b).getTime(), distance: p.to }];
    const way = reconstructGap(route.profile, start, end, usualFlatKmh);
    return way ? [{ ...way, start, end }] : [];
  });
  if (gaps.length === 0) return 0;
  await tx.execute(sql`
    insert into trailguard.signal_gaps (event_id, runner_id, started_at, ended_at, from_m, to_m, gain_m, confidence, path_geom)
    select ${runner.eventId}, ${runner.id}, g.started, g.ended, g.from_m, g.to_m, g.gain, g.confidence, trailguard.route_slice(${route.id}, g.from_m, g.to_m)
    from jsonb_to_recordset(${JSON.stringify(gaps.map((g) => ({ started: new Date(g.start.at).toISOString(), ended: new Date(g.end.at).toISOString(), from_m: g.start.distance, to_m: g.end.distance, gain: g.gainM, confidence: g.confidence })))}::jsonb)
      as g (started timestamptz, ended timestamptz, from_m float8, to_m float8, gain int, confidence real)`);
  const points = gaps.flatMap((g) => g.points.map((p) => ({ at: new Date(p.at).toISOString(), distance: p.distance, speed: p.speedKmh })));
  await tx.execute(sql`
    insert into trailguard.telemetry_points (runner_id, event_id, point_geom, speed_kmh, is_interpolated, recorded_at, distance_m, offset_m)
    select ${runner.id}, ${runner.eventId}, trailguard.point_at(${route.id}, p.distance), p.speed, true, p.at, p.distance, 0
    from jsonb_to_recordset(${JSON.stringify(points)}::jsonb) as p (at timestamptz, distance float8, speed float8)
    on conflict (runner_id, recorded_at) do nothing`);
  return gaps.length;
}
