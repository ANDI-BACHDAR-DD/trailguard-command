import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { asServer, type Tx } from "../db/client";
import { checkpointLogs, runners } from "../db/schema";
import { AppError } from "../errors";
import { freshness } from "../geo/course";
import { readTrack } from "../geo/effort";
import { projectCutoff, type CotStatus } from "../race/cutoff";
import { assessRisk } from "../risk/hypothermia";
import { courseWeather, weatherAt, type PlaceWeather } from "../risk/weather";
import { loadContext, type RaceContext } from "./context";
import { rebuildGaps } from "./gaps";
import { statusFrom, syncIncidents, type Alert, type IncidentType } from "./incidents";
import { advance, nextStation, type Fix, type Journey } from "./journey";
import type { Sender } from "./keys";
import type { Packet, Rejection } from "./packet";

/** Device clocks drift a little. A packet further in the future than this would block every real one after it. */
const CLOCK_SKEW_MS = 2 * 60_000;
/** Back within this distance counts as back on the trail. Lower than the 50 m that raises the alert, so it does not flicker at the edge. */
const BACK_ON_COURSE_M = 40;
/** How much of a runner's own track says how fast they are. */
const TRACK_MS = 150 * 60_000;

export type RunnerReport = {
  bib_number: string; status: string; distance_along_route_m: number; reconstructed_gaps: number;
  next_station: { name: string; distance_m: number; closes_at: string; projected_eta: string | null; cutoff_status: CotStatus } | null;
};
export type IngestReport = { accepted: number; duplicates: number; rejected: Rejection[]; runners: RunnerReport[] };

/**
 * F-04, F-06, F-07 and F-08 for one request. Each runner is handled in a transaction of their own, with their row
 * locked, so two requests for the same runner cannot overtake each other and one runner's trouble does not undo another's.
 */
export async function ingest(sender: Sender, incoming: readonly { index: number; packet: Packet }[], now = Date.now(), simulated?: { weather: PlaceWeather[] }): Promise<IngestReport> {
  const race = await loadContext(sender.eventId, now);
  if (race.status === "COMPLETED") throw new AppError(409, "RACE_OVER", "This race is over. Positions are no longer recorded.");
  // A real signal carries today's time, hours ahead of the simulated race. Mixing the two would tear its track apart.
  if (race.simulated && !simulated) throw new AppError(409, "SIMULATED", "This race is being simulated. Stop the simulation to use a beacon in it.");
  // Fetched before any row is locked, and never waited for longer than its own timeout.
  const weather = simulated?.weather ?? (await courseWeather(race.eventId, race.places));

  const rejected: Rejection[] = [];
  const byBib = new Map<string, Packet[]>();
  for (const { index, packet: sent } of incoming) {
    // A phone with a wrong clock may still call for help: the call counts from the moment it arrives.
    const packet = sent.is_sos && sent.recorded_at > now ? { ...sent, recorded_at: now } : sent;
    const refuse = (code: string, message: string) => rejected.push({ index, code, message });
    if (sender.runner && packet.bib_number !== sender.runner.bib) refuse("WRONG_BIB", `This beacon belongs to ${sender.runner.bib}.`);
    else if (packet.recorded_at > now + CLOCK_SKEW_MS) refuse("IN_THE_FUTURE", "recorded_at is ahead of our clock. Check the time on the device.");
    else if (packet.recorded_at < race.start && !packet.is_sos) refuse("BEFORE_START", "The race had not started yet.");
    else byBib.set(packet.bib_number, [...(byBib.get(packet.bib_number) ?? []), packet]);
  }

  const report: IngestReport = { accepted: 0, duplicates: 0, rejected, runners: [] };
  for (const [bib, packets] of byBib) {
    const result = await asServer((tx) => ingestRunner(tx, race, bib, packets, weather, now));
    if (!result) {
      for (const { index, packet } of incoming) if (packet.bib_number === bib) rejected.push({ index, code: "UNKNOWN_BIB", message: `No runner ${bib} in this race.` });
      continue;
    }
    report.accepted += result.accepted;
    report.duplicates += result.duplicates;
    report.runners.push(result.runner);
  }
  return report;
}

type Placed = Fix & { battery: number | null; heart: number | null; sos: boolean };

async function ingestRunner(tx: Tx, race: RaceContext, bib: string, packets: readonly Packet[], weather: PlaceWeather[] | null, now: number) {
  const [runner] = await tx.select().from(runners).where(and(eq(runners.eventId, race.eventId), eq(runners.bibNumber, bib))).for("update");
  if (!runner) return null;
  const route = { id: race.routeId, profile: race.profile };
  const lastAt = runner.lastSeenAt?.getTime() ?? race.start;
  const last = await lastPosition(tx, runner.id, race);

  // An SOS without a position is placed where the runner was last seen.
  const located = packets.map((p) => ({ ...p, lat: p.lat ?? last.lat, lng: p.lng ?? last.lng, blind: p.lat == null })).sort((a, b) => a.recorded_at - b.recorded_at);
  const unique = located.filter((p, i) => i === 0 || p.recorded_at !== located[i - 1]!.recorded_at);
  const sos = located.filter((p) => p.is_sos).at(-1);
  const withFix = unique.filter((p) => !p.blind);
  const late = withFix.filter((p) => p.recorded_at <= lastAt && runner.lastSeenAt);
  const fresh = withFix.filter((p) => p.recorded_at > lastAt || !runner.lastSeenAt);

  let [accepted, reconstructed] = [0, 0];
  if (late.length) {
    const before = await neighbour(tx, runner.id, late[0]!.recorded_at, "before");
    const after = await neighbour(tx, runner.id, late.at(-1)!.recorded_at, "after");
    const placed = await match(tx, race, late, before ?? { at: race.start, distance: 0 }, runner.flatKmh);
    const span = { from: before?.at ?? late[0]!.recorded_at, to: after?.at ?? late.at(-1)!.recorded_at };
    // Guesses go first: one of them could sit on the very second of a real point.
    await tx.execute(sql`delete from trailguard.telemetry_points where runner_id = ${runner.id} and is_interpolated and recorded_at between ${new Date(span.from).toISOString()} and ${new Date(span.to).toISOString()}`);
    accepted += await store(tx, runner, placed, before);
    reconstructed += await rebuildGaps(tx, runner, route, runner.flatKmh, span);
  }

  const before = { at: lastAt, distance: runner.distanceAlongRouteM };
  const fixes = fresh.length ? await match(tx, race, fresh, before, runner.flatKmh) : [];
  const alerts: Partial<Record<IncidentType, Alert | null>> = {};
  let state: { journey: Journey; flatKmh: number | null; cutoff: { status: CotStatus; eta: number | null } } | null = null;
  const fix = fixes.at(-1);
  const active = !["FINISHED", "DNF"].includes(runner.status) || (await hasOpenSos(tx, runner.id, runner.status));

  if (fix) {
    accepted += await store(tx, runner, fixes, runner.lastSeenAt ? before : null);
    if (runner.lastSeenAt) reconstructed += await rebuildGaps(tx, runner, route, runner.flatKmh, { from: lastAt, to: fix.at });
    const visits = await tx.select().from(checkpointLogs).where(eq(checkpointLogs.runnerId, runner.id));
    const journey = advance({
      ...before,
      stay: runner.staySince && runner.stayLat !== null && runner.stayLng !== null ? { lat: runner.stayLat, lng: runner.stayLng, since: runner.staySince.getTime() } : null,
      visits: visits.map((v) => ({ stationId: v.aidStationId, inAt: v.inTime.getTime(), outAt: v.outTime?.getTime() ?? null })),
    }, fixes, race.stations, race.profile);

    const track = await recentTrack(tx, runner.id, fix.at);
    const leftStation = Math.max(-Infinity, ...journey.visits.map((v) => v.outAt ?? fix.at));
    const { flatKmh: measured, drop } = readTrack(race.profile, track, fix.at, leftStation);
    const elapsed = (fix.at - race.start) / 1000;
    // The track is an average over the last hours, so it is compared with how fresh they were halfway through it.
    const flatKmh = measured ? measured / freshness(Math.max(0, elapsed - TRACK_MS / 2000)) : runner.flatKmh;
    state = { journey, flatKmh, cutoff: cutoffFor(race, journey, flatKmh, elapsed) };

    if (active) Object.assign(alerts, judge({ race, fix, journey, drop, weather, cutoff: state.cutoff }));
  }
  if (sos) alerts.SOS_EMERGENCY = { severity: "CRITICAL", description: sosDescription(sos.heart_rate, sos.battery_pct, sos.blind ? lastAt : null, sos.recorded_at), lat: sos.lat, lng: sos.lng, elevation: fix?.elevation ?? runner.currentElevationM, at: Math.min(sos.recorded_at, now) };

  const open = await syncIncidents(tx, { id: runner.id, eventId: race.eventId }, alerts, now);
  const journey = state?.journey ?? { ...before, stay: null, visits: [] };
  const finish = race.stations.find((s) => s.kind === "FINISH");
  const finished = runner.status === "FINISHED" || (!!finish && journey.visits.some((v) => v.stationId === finish.id));
  const status = statusFrom(open, { finished, withdrew: runner.status === "DNF", atStation: state ? !!fix?.stationId : runner.status === "AT_AID_STATION" });
  if (state && fix) await save(tx, runner.id, race, state, fix, fixes, status);
  else if (status !== runner.status) await tx.update(runners).set({ status }).where(eq(runners.id, runner.id));

  const next = finished || runner.status === "DNF" ? null : state ? nextStation(state.journey, race.stations) : null;
  return {
    accepted: accepted + (sos?.blind ? 1 : 0), duplicates: packets.length - accepted - (sos?.blind ? 1 : 0),
    runner: {
      bib_number: bib, status, distance_along_route_m: Math.round(state?.journey.distance ?? runner.distanceAlongRouteM), reconstructed_gaps: reconstructed,
      next_station: next && state ? { name: next.name, distance_m: Math.round(next.distance - state.journey.distance), closes_at: new Date(next.cutoff).toISOString(), projected_eta: state.cutoff.eta === null ? null : new Date(state.cutoff.eta).toISOString(), cutoff_status: state.cutoff.status } : null,
    } satisfies RunnerReport,
  };
}

/** Turns the last fix and what led to it into alerts to raise (or null: to close). */
function judge({ race, fix, journey, drop, weather, cutoff }: { race: RaceContext; fix: Fix; journey: Journey; drop: number | null; weather: PlaceWeather[] | null; cutoff: { status: CotStatus; eta: number | null } }) {
  const here = { lat: fix.lat, lng: fix.lng, elevation: fix.elevation, at: fix.at };
  const alerts: Partial<Record<IncidentType, Alert | null>> = {};
  const finish = race.stations.find((s) => s.kind === "FINISH");
  if (finish && journey.visits.some((v) => v.stationId === finish.id)) return { OFF_COURSE: null, STATIONARY_DANGER: null, PROJECTED_COT_MISS: null };

  if (fix.offCourse) alerts.OFF_COURSE = { ...here, severity: "HIGH", description: `${Math.round(fix.offset)} m from the trail near km ${(fix.distance / 1000).toFixed(1)}.` };
  else if (fix.offset <= BACK_ON_COURSE_M) alerts.OFF_COURSE = null;

  const risk = assessRisk({ atStation: fix.stationId !== null, stayMinutes: journey.stay ? (fix.at - journey.stay.since) / 60_000 : 0, elevationM: fix.elevation, paceDrop: drop, weather: weatherAt(weather, fix) });
  alerts.STATIONARY_DANGER = risk?.type === "STATIONARY_DANGER" ? { ...here, severity: risk.severity, description: risk.description } : null;
  // Someone who was that cold is not fine because they took a few steps. A person closes this one.
  if (risk?.type === "HYPOTHERMIA_RISK") alerts.HYPOTHERMIA_RISK = { ...here, severity: risk.severity, description: risk.description };

  const next = nextStation(journey, race.stations);
  if (cutoff.status === "MISSED" && next && cutoff.eta !== null) {
    alerts.PROJECTED_COT_MISS = { ...here, severity: "MEDIUM", description: `Expected at ${next.name} ${Math.max(1, Math.ceil((cutoff.eta - next.cutoff) / 60_000))} min after it closes.` };
  } else if (cutoff.status === "ON_TRACK") alerts.PROJECTED_COT_MISS = null;
  return alerts;
}

function cutoffFor(race: RaceContext, journey: Journey, flatKmh: number | null, elapsedSeconds: number): { status: CotStatus; eta: number | null } {
  const next = nextStation(journey, race.stations);
  if (!next || !flatKmh) return { status: "ON_TRACK", eta: null };
  const { etaSeconds, status } = projectCutoff({ profile: race.profile, from: journey.distance, to: next.distance, flatKmh, elapsedSeconds, cutoffSeconds: (next.cutoff - race.start) / 1000 });
  return { status, eta: race.start + etaSeconds * 1000 };
}

function sosDescription(heart: number | null, battery: number | null, seenAt: number | null, at: number): string {
  const facts = [seenAt === null ? null : `No GPS fix: position is from ${Math.max(0, Math.round((at - seenAt) / 60_000))} min before.`, heart === null ? null : `Heart rate ${heart}.`, battery === null ? null : `Battery ${battery}%.`];
  return ["The runner asked for help.", ...facts].filter(Boolean).join(" ");
}

const hasOpenSos = async (tx: Tx, runnerId: string, status: string) => status === "SOS_EMERGENCY" && (await tx.execute(sql`select 1 from trailguard.incidents where runner_id = ${runnerId} and type = 'SOS_EMERGENCY' and status <> 'RESOLVED'`)).length > 0;

/** Where the runner was last seen, or the start line if they never were. */
async function lastPosition(tx: Tx, runnerId: string, race: RaceContext): Promise<{ lat: number; lng: number }> {
  const [row] = await tx.execute<{ lat: number | null; lng: number | null }>(sql`select extensions.st_y(last_position_geom) as lat, extensions.st_x(last_position_geom) as lng from trailguard.runners where id = ${runnerId}`);
  const start = race.profile[0]!;
  return { lat: row?.lat ?? start.lat, lng: row?.lng ?? start.lng };
}

/** The closest recorded point before or after a moment. */
async function neighbour(tx: Tx, runnerId: string, at: number, side: "before" | "after"): Promise<{ at: number; distance: number } | null> {
  const moment = new Date(at).toISOString();
  const where = side === "before" ? sql`recorded_at < ${moment} order by recorded_at desc` : sql`recorded_at > ${moment} order by recorded_at`;
  const [row] = await tx.execute<{ at: string; distance: number }>(sql`select recorded_at as at, distance_m as distance from trailguard.telemetry_points where runner_id = ${runnerId} and not is_interpolated and distance_m is not null and ${where} limit 1`);
  return row ? { at: new Date(row.at).getTime(), distance: row.distance } : null;
}

type Located = Packet & { lat: number; lng: number };
async function match(tx: Tx, race: RaceContext, packets: readonly Located[], from: { at: number; distance: number }, flatKmh: number | null): Promise<Placed[]> {
  const points = packets.map((p) => ({ at: new Date(p.recorded_at).toISOString(), lat: p.lat, lng: p.lng }));
  // On mountain trails people cover ground at roughly 60 % of their flat speed.
  const speed = Math.min(3, Math.max(0.5, ((flatKmh ?? 6) / 3.6) * 0.6));
  const rows = await tx.execute<{ at: string; distance: number; offset: number; offCourse: boolean; elevation: number; stationId: string | null }>(sql`
    select recorded_at as at, distance_m as distance, offset_m as "offset", is_off_course as "offCourse", elevation_m as elevation, station_id as "stationId"
    from trailguard.match_track(${race.routeId}, ${JSON.stringify(points)}::jsonb, ${from.distance}, ${new Date(from.at).toISOString()}, ${speed})`);
  return rows.map((r, i) => {
    const p = packets[i]!;
    // The barometer or GPS height when there is one off the trail; on it, the course knows better.
    return { ...r, at: p.recorded_at, lat: p.lat, lng: p.lng, elevation: r.offCourse && p.elevation_m != null ? p.elevation_m : r.elevation, battery: p.battery_pct, heart: p.heart_rate, sos: p.is_sos };
  });
}

/** Saves real points. A point that is already there is left alone, so a batch can be sent twice without harm. Returns how many were new. */
async function store(tx: Tx, runner: { id: string; eventId: string }, fixes: readonly Placed[], before: { at: number; distance: number } | null): Promise<number> {
  const rows = fixes.map((f, i) => {
    const previous = i > 0 ? fixes[i - 1]! : before;
    const seconds = previous ? (f.at - previous.at) / 1000 : 0;
    return { at: new Date(f.at).toISOString(), lat: f.lat, lng: f.lng, ele: f.elevation, distance: f.distance, offset: f.offset, speed: previous && seconds >= 5 ? Math.min(40, (Math.abs(f.distance - previous.distance) / seconds) * 3.6) : null };
  });
  const inserted = await tx.execute(sql`
    insert into trailguard.telemetry_points (runner_id, event_id, point_geom, speed_kmh, recorded_at, distance_m, offset_m)
    select ${runner.id}, ${runner.eventId}, extensions.st_setsrid(extensions.st_makepoint(p.lng, p.lat, p.ele), 4326), p.speed, p.at, p.distance, p."offset"
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as p (at timestamptz, lat float8, lng float8, ele float8, distance float8, "offset" float8, speed float8)
    on conflict (runner_id, recorded_at) do nothing returning 1`);
  return inserted.length;
}

/** The last two and a half hours of recorded points, thinned to one every two minutes. */
async function recentTrack(tx: Tx, runnerId: string, until: number) {
  const rows = await tx.execute<{ at: string; distance: number }>(sql`
    select distinct on (date_bin('2 minutes', recorded_at, 'epoch')) recorded_at as at, distance_m as distance from trailguard.telemetry_points
    where runner_id = ${runnerId} and not is_interpolated and distance_m is not null and recorded_at between ${new Date(until - TRACK_MS).toISOString()} and ${new Date(until).toISOString()}
    order by date_bin('2 minutes', recorded_at, 'epoch'), recorded_at desc`);
  return rows.map((r) => ({ at: new Date(r.at).getTime(), distance: r.distance }));
}

async function save(tx: Tx, runnerId: string, race: RaceContext, state: { journey: Journey; flatKmh: number | null; cutoff: { status: CotStatus; eta: number | null } }, fix: Placed, fixes: readonly Placed[], status: (typeof runners.$inferSelect)["status"]) {
  const { journey, flatKmh, cutoff } = state;
  const latest = <K extends "battery" | "heart">(key: K) => fixes.findLast((f) => f[key] !== null)?.[key];
  const [battery, heart] = [latest("battery"), latest("heart")];
  const elapsed = (fix.at - race.start) / 1000;
  await tx.update(runners).set({
    status, distanceAlongRouteM: journey.distance, currentElevationM: Math.round(fix.elevation), lastSeenAt: new Date(fix.at), flatKmh,
    gapPaceMinPerKm: flatKmh ? 60 / (flatKmh * freshness(elapsed)) : null,
    projectedNextCotStatus: cutoff.status, nextStationEta: cutoff.eta === null ? null : new Date(cutoff.eta),
    stayLat: journey.stay?.lat ?? null, stayLng: journey.stay?.lng ?? null, staySince: journey.stay ? new Date(journey.stay.since) : null,
    ...(battery != null && { batteryPct: battery }), ...(heart != null && { heartRate: heart }),
  }).where(eq(runners.id, runnerId));
  await tx.execute(sql`update trailguard.runners set last_position_geom = extensions.st_setsrid(extensions.st_makepoint(${fix.lng}::float8, ${fix.lat}::float8, ${fix.elevation}::float8), 4326) where id = ${runnerId}`);
  if (journey.visits.length) {
    const visits = journey.visits.map((v) => ({ eventId: race.eventId, runnerId, aidStationId: v.stationId, inTime: new Date(v.inAt), outTime: v.outAt === null ? null : new Date(v.outAt) }));
    await tx.insert(checkpointLogs).values(visits).onConflictDoUpdate({ target: [checkpointLogs.runnerId, checkpointLogs.aidStationId], set: { outTime: sql`excluded.out_time` } });
  }
}
