import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import type { incidentType, runnerStatus, severity } from "../db/schema";

export type IncidentType = (typeof incidentType.enumValues)[number];
type Status = (typeof runnerStatus.enumValues)[number];
type Severity = (typeof severity.enumValues)[number];
export type Alert = { severity: Severity; description: string; lat: number; lng: number; elevation: number; at: number };

/** After a person closes an alert, the same one stays quiet for this long. An SOS is never held back. */
const QUIET_MINUTES = 30;

/**
 * Brings a runner's alerts in line with what was just measured. For each type: an alert raises or updates it, null says
 * the cause is gone and closes it if nobody was sent out yet, and a type left out is not touched.
 * Returns the types that are active afterwards.
 */
export async function syncIncidents(tx: Tx, runner: { id: string; eventId: string }, wanted: Partial<Record<IncidentType, Alert | null>>, now: number): Promise<Set<IncidentType>> {
  const entries = Object.entries(wanted) as [IncidentType, Alert | null][];
  const raise = entries.filter((e): e is [IncidentType, Alert] => e[1] !== null).map(([type, a]) => ({ type, ...a, at: new Date(a.at).toISOString() }));
  const close = entries.filter(([, a]) => a === null).map(([type]) => type);
  const nowIso = new Date(now).toISOString();
  if (close.length) {
    await tx.execute(sql`update trailguard.incidents set status = 'RESOLVED', resolved_at = greatest(${nowIso}::timestamptz, created_at)
      where runner_id = ${runner.id} and status = 'OPEN' and type::text in (select jsonb_array_elements_text(${JSON.stringify(close)}::jsonb))`);
  }
  if (raise.length) {
    await tx.execute(sql`
      insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom, created_at)
      select ${runner.eventId}, ${runner.id}, i.type, i.severity, i.description, extensions.st_setsrid(extensions.st_makepoint(i.lng, i.lat, i.elevation), 4326), i.at
      from jsonb_to_recordset(${JSON.stringify(raise)}::jsonb) as i (type trailguard.incident_type, severity trailguard.severity, description text, lat float8, lng float8, elevation float8, at timestamptz)
      where i.type = 'SOS_EMERGENCY' or not exists (select from trailguard.incidents old where old.runner_id = ${runner.id} and old.type = i.type
        and old.resolved_by is not null and old.resolved_at > ${nowIso}::timestamptz - make_interval(mins => ${QUIET_MINUTES}))
      on conflict (runner_id, type) where status <> 'RESOLVED'
      do update set severity = excluded.severity, description = excluded.description, incident_geom = excluded.incident_geom`);
  }
  const rows = await tx.execute<{ type: IncidentType }>(sql`select type from trailguard.incidents where runner_id = ${runner.id} and status <> 'RESOLVED'`);
  return new Set(rows.map((r) => r.type));
}

/** One word for a runner with several things going on: the one that needs people first. */
export function statusFrom(active: ReadonlySet<IncidentType>, where: { finished: boolean; withdrew: boolean; atStation: boolean }): Status {
  if (active.has("SOS_EMERGENCY")) return "SOS_EMERGENCY";
  if (where.withdrew) return "DNF";
  if (where.finished) return "FINISHED";
  if (active.has("HYPOTHERMIA_RISK")) return "HYPOTHERMIA_RISK";
  if (active.has("OFF_COURSE")) return "OFF_COURSE";
  if (active.has("STATIONARY_DANGER")) return "STATIONARY_DANGER";
  return where.atStation ? "AT_AID_STATION" : "RACING";
}
