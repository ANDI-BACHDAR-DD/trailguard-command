import "server-only";
import { and, eq, sql } from "drizzle-orm";
import course from "../../../data/rinjani-100k.json";
import { asServer, type Tx } from "../db/client";
import { aidStations, checkpointLogs, events, profiles, raceRoutes } from "../db/schema";
import { elevationAt, freshness, gradeAt, speedAt, type Profile } from "../geo/course";
import { lineStringZ, type LngLatEle } from "../geo/sql";
import { gradeAdjustedPace } from "../geo/tobler";
import { projectCutoff } from "../race/cutoff";
import { createRandom } from "../race/random";
import { flatSpeedFor, simulateRunner, type Stop } from "../race/simulate";
import { rebuildGaps } from "../telemetry/gaps";
import { contactPhone, DEMO_EVENT_ID, DEMO_OWNER, DEMO_SLUG, EVENT, FINISH, ROUTE, RUNNERS, STATIONS } from "./data";

const [MINUTE, HOUR] = [60, 3600];
const TRACK_HOURS = 2;
const PING_SECONDS = 2 * MINUTE;

/**
 * The shared demo race, rebuilt when it is older than `olderThanMinutes` so that it always looks live. The row lock makes
 * visitors who arrive together share one rebuild. Returns whether it rebuilt.
 */
export async function seedDemo({ ownerId, olderThanMinutes, now = new Date() }: { ownerId: string; olderThanMinutes?: number; now?: Date }): Promise<boolean> {
  return asServer(async (tx) => {
    const [profile] = await tx.select().from(profiles).where(eq(profiles.id, ownerId)).for("update");
    if (!profile) throw new Error("The demo profile does not exist yet");
    if (olderThanMinutes && profile.demoSeededAt && now.getTime() - profile.demoSeededAt.getTime() < olderThanMinutes * 60_000) return false;
    // Whatever visitors added goes too, together with everything that hangs off an event.
    await tx.delete(events).where(eq(events.organizerId, ownerId));
    await buildRace(tx, { ownerId, now, id: DEMO_EVENT_ID, slug: DEMO_SLUG });
    await tx.update(profiles).set({ demoSeededAt: now, fullName: DEMO_OWNER }).where(eq(profiles.id, ownerId));
    return true;
  });
}

/** The same race as an example in someone's own account. Loading it again starts it over. */
export async function seedExample({ ownerId, now = new Date() }: { ownerId: string; now?: Date }): Promise<void> {
  const slug = `${DEMO_SLUG}-${ownerId.slice(0, 8)}`;
  await asServer(async (tx) => {
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, ownerId)).for("update");
    await tx.delete(events).where(and(eq(events.organizerId, ownerId), eq(events.slug, slug)));
    await buildRace(tx, { ownerId, now, id: crypto.randomUUID(), slug });
  });
}

/**
 * The race about seven hours in: leaders past the lake and down the Torean valley, the last runners on the summit ridge.
 * Positions are not written by hand. Every runner is simulated over the compiled course at the speed its slopes allow.
 */
async function buildRace(tx: Tx, { ownerId, now, id, slug }: { ownerId: string; now: Date; id: string; slug: string }) {
  // Races start on the half hour.
  const start = new Date(Math.floor((now.getTime() - 7 * HOUR * 1000) / (30 * 60_000)) * 30 * 60_000);
  const elapsed = (now.getTime() - start.getTime()) / 1000;
  const time = (seconds: number) => new Date(start.getTime() + seconds * 1000);
  await tx.insert(events).values({ id, organizerId: ownerId, slug, startTime: start, status: "LIVE", isDemo: true, ...EVENT });
  await tx.execute(sql`insert into trailguard.race_routes (event_id, name, attribution, route_geom)
    values (${id}, ${ROUTE.name}, ${ROUTE.attribution}, ${lineStringZ(course as unknown as LngLatEle[])})`);
  const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, id));
  const profile: Profile = route!.elevationProfile;
  const finish = profile.at(-1)!.dist_m;

  const stations = [...STATIONS.map((s) => ({ ...s, kind: "AID_STATION" })), { ...FINISH, kind: "FINISH", distance: finish, gear: null }]
    .map((s, i) => ({ kind: s.kind, name: s.name, sequence: i + 1, distance: s.distance, cutoff: s.cutoffHours * HOUR, gear: s.gear }));
  await tx.execute(sql`
    insert into trailguard.aid_stations (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, cot_time, gear_note, location_geom)
    select ${id}, s.kind, s.name, s.sequence, s.distance, round(extensions.st_z(p.at)), ${start.toISOString()}::timestamptz + make_interval(secs => s.cutoff), s.gear, p.at
    from jsonb_to_recordset(${JSON.stringify(stations)}::jsonb) as s (kind trailguard.station_kind, name text, sequence int, distance float8, cutoff float8, gear text),
      lateral (select trailguard.point_at(${route!.id}, s.distance) as at) p`);

  const random = createRandom(100);
  const summit = profile.reduce((best, p) => (p.ele_m > best.ele_m ? p : best));
  const placed = {
    valley: 31_000,
    "crater descent": 23_600,
    // Between two stations and below the rescue units, so that who gets there first is a real question.
    "lake descent": 28_400,
    "summit ridge": profile.find((p) => p.ele_m >= 3400 && p.dist_m < summit.dist_m)!.dist_m,
  };
  const field = RUNNERS.map((r, index) => {
    const stops: Stop[] = STATIONS.map((s, i) => ({ sequence: i + 1, distance: s.distance, dwellSeconds: Math.round(s.dwellMinutes * MINUTE * random.between(0.7, 1.6)) }));
    // Beacons do not ping in step, so each runner's last signal is a little older than now.
    const pinged = elapsed - (r.silentMinutes ? r.silentMinutes * MINUTE : random.between(5, 100));
    const stopped = (r.stoppedMinutes ?? 0) * MINUTE;
    const base = { profile, stops, until: pinged - stopped };
    const flatKmh = r.at ? flatSpeedFor(placed[r.at], base) : r.flatKmh;
    const race = simulateRunner({ ...base, flatKmh, retiresAt: r.retiresAt, fixEvery: PING_SECONDS, fixesFrom: elapsed - TRACK_HOURS * HOUR });
    // Someone who sits down keeps sending the same place.
    for (let at = pinged - stopped; at < pinged; at += PING_SECONDS) race.fixes.push({ at, distance: race.distance, speedKmh: 0 });
    const withdrew = r.retiresAt !== undefined && race.resting;
    const lastSeen = withdrew ? race.visits.at(-1)!.inAt + 55 * MINUTE : pinged;
    const next = stations.find((s) => s.distance > race.distance + 1);
    const cutoff = next && !withdrew ? projectCutoff({ profile, from: race.distance, to: next.distance, flatKmh, elapsedSeconds: pinged, cutoffSeconds: next.cutoff }) : null;
    const grade = gradeAt(profile, race.distance);
    return {
      ...r, index, race, next, cutoff, withdrew, lastSeen,
      row: {
        bib: r.bib, name: r.name, gender: r.gender, nationality: r.nationality, blood: r.blood, allergies: r.allergies, contact: r.contact, phone: contactPhone(index),
        status: withdrew ? "DNF" : stopped ? "STATIONARY_DANGER" : race.finishedAt !== null ? "FINISHED" : race.resting ? "AT_AID_STATION" : "RACING",
        distance: race.distance, elevation: Math.round(elevationAt(profile, race.distance)),
        gap: race.resting || stopped || race.finishedAt !== null ? null : gradeAdjustedPace(speedAt(profile, race.distance, flatKmh, pinged), grade),
        cot: cutoff?.status ?? "ON_TRACK", eta: cutoff && time(cutoff.etaSeconds).toISOString(), flat: flatKmh, battery: Math.round(random.between(38, 91)),
        heart: withdrew ? null : Math.round(race.resting ? random.between(92, 112) : random.between(128, 168)), seen: time(lastSeen).toISOString(),
        stay: stopped ? time(pinged - stopped).toISOString() : null,
      },
    };
  });

  const inserted = await tx.execute<{ id: string; bib: string }>(sql`
    insert into trailguard.runners (event_id, bib_number, full_name, gender, nationality, blood_type, allergies, emergency_contact_name, emergency_contact_phone, status,
      distance_along_route_m, current_elevation_m, gap_pace_min_per_km, projected_next_cot_status, next_station_eta, flat_kmh, battery_pct, heart_rate, last_seen_at, last_position_geom, stay_since, stay_lat, stay_lng)
    select ${id}, r.bib, r.name, r.gender, r.nationality, r.blood, r.allergies, r.contact, r.phone, r.status,
      r.distance, r.elevation, r.gap, r.cot, r.eta, r.flat, r.battery, r.heart, r.seen, p.at, r.stay, case when r.stay is not null then extensions.st_y(p.at) end, case when r.stay is not null then extensions.st_x(p.at) end
    from jsonb_to_recordset(${JSON.stringify(field.map((f) => f.row))}::jsonb) as r (bib text, name text, gender text, nationality text, blood text, allergies text, contact text, phone text,
      status trailguard.runner_status, distance float8, elevation int, gap float8, cot trailguard.cot_status, eta timestamptz, flat float8, battery int, heart int, seen timestamptz, stay timestamptz),
      lateral (select trailguard.point_at(${route!.id}, r.distance) as at offset 0) p
    returning id, bib_number as bib`);
  const runnerId = new Map(inserted.map((r) => [r.bib, r.id]));

  // The last two hours of GPS. Real receivers wander a few metres among trees, so these do too.
  // The signal behind each runner's row is a point like any other: the next one is measured from it.
  const latest = (f: (typeof field)[number]) => ({ at: f.lastSeen, distance: f.race.distance, speedKmh: f.race.resting || f.stoppedMinutes || f.race.finishedAt !== null ? 0 : speedAt(profile, f.race.distance, f.row.flat, f.lastSeen) });
  const points = field.flatMap((f) => [...f.race.fixes, latest(f)].filter((fix, i, all) => (i === all.length - 1 || fix.at < f.lastSeen) && !(f.lost && fix.at > elapsed - f.lost.from * MINUTE && fix.at < elapsed - f.lost.to * MINUTE)).map((fix) => ({
    runner: runnerId.get(f.bib), at: time(fix.at).toISOString(), distance: fix.distance, speed: fix.speedKmh, drift: random.between(0, 8), bearing: random.between(0, 2 * Math.PI),
  })));
  await tx.execute(sql`
    insert into trailguard.telemetry_points (runner_id, event_id, point_geom, speed_kmh, recorded_at, distance_m, offset_m)
    select t.runner, ${id}, extensions.st_setsrid(extensions.st_makepoint(extensions.st_x(g.moved), extensions.st_y(g.moved), extensions.st_z(g.exact)), 4326), t.speed, t.at, t.distance, t.drift
    from jsonb_to_recordset(${JSON.stringify(points)}::jsonb) as t (runner uuid, at timestamptz, distance float8, speed float8, drift float8, bearing float8),
      lateral (select trailguard.point_at(${route!.id}, t.distance) as exact offset 0) p,
      lateral (select p.exact, extensions.st_project(extensions.geography(p.exact), t.drift, t.bearing)::extensions.geometry as moved) g`);

  // Dead zones some of them have already come out of, reconstructed by the same code that handles live signals.
  for (const f of field.filter((r) => r.lost)) {
    await rebuildGaps(tx, { id: runnerId.get(f.bib)!, eventId: id }, { id: route!.id, profile }, f.row.flat * freshness(elapsed), { from: start.getTime(), to: now.getTime() });
  }

  const stationIds = await tx.select({ id: aidStations.id, sequence: aidStations.sequenceOrder }).from(aidStations).where(eq(aidStations.eventId, id));
  const stationId = new Map(stationIds.map((s) => [s.sequence, s.id]));
  await tx.insert(checkpointLogs).values(field.flatMap((f) => f.race.visits.map((v) => ({
    eventId: id, runnerId: runnerId.get(f.bib)!, aidStationId: stationId.get(v.sequence)!, inTime: time(v.inAt), outTime: v.outAt === null ? null : time(v.outAt),
  }))));

  const units = [
    { callsign: "SAR-ALPHA-1", type: "MEDIC", distance: STATIONS[0].distance },
    { callsign: "SAR-BRAVO-2", type: "SWEEPER", distance: Math.min(...field.filter((f) => !f.withdrew).map((f) => f.race.distance)) - 900 },
    { callsign: "SAR-CHARLIE-3", type: "EVAC_TEAM", distance: STATIONS[1].distance },
  ];
  await tx.execute(sql`
    insert into trailguard.sar_units (event_id, callsign, unit_type, current_distance_m, current_geom, updated_at)
    select ${id}, u.callsign, u.type, u.distance, trailguard.point_at(${route!.id}, u.distance), ${now.toISOString()}
    from jsonb_to_recordset(${JSON.stringify(units)}::jsonb) as u (callsign text, type trailguard.sar_type, distance float8)`);

  const incidents = [
    ...field.filter((f) => f.withdrew).map((f) => {
      const arrived = f.race.visits.at(-1)!.inAt;
      return { runner: runnerId.get(f.bib), type: "HYPOTHERMIA_RISK", severity: "HIGH", unit: "SAR-ALPHA-1", distance: f.race.distance, at: time(arrived + 4 * MINUTE), resolved: time(arrived + 55 * MINUTE),
        description: "Arrived shivering, pace down 52% over the last climb. Warmed by the medic team at Plawangan Sembalun and withdrew from the race." };
    }),
    ...field.filter((f) => f.stoppedMinutes).map((f) => ({ runner: runnerId.get(f.bib), type: "STATIONARY_DANGER", severity: "HIGH", unit: null, distance: f.race.distance, at: time(elapsed - 3 * MINUTE), resolved: null,
      description: `Has not moved for ${f.stoppedMinutes} min at ${f.row.elevation.toLocaleString("en-US")} m.` })),
    ...field.filter((f) => f.cutoff?.status === "MISSED" && f.next).map((f) => {
      const late = Math.ceil((f.cutoff!.etaSeconds - f.next!.cutoff) / MINUTE);
      return { runner: runnerId.get(f.bib), type: "PROJECTED_COT_MISS", severity: "MEDIUM", unit: null, distance: f.race.distance, at: time(elapsed - 12 * MINUTE), resolved: null,
        description: `Expected at ${f.next!.name} ${late} min after it closes.` };
    }),
  ];
  await tx.execute(sql`
    insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom, assigned_sar_id, status, created_at, resolved_at)
    select ${id}, i.runner, i.type, i.severity, i.description, trailguard.point_at(${route!.id}, i.distance), u.id,
      case when i.resolved is null then 'OPEN' else 'RESOLVED' end::trailguard.incident_status, i.at, i.resolved
    from jsonb_to_recordset(${JSON.stringify(incidents)}::jsonb) as i (runner uuid, type trailguard.incident_type, severity trailguard.severity, unit text, distance float8, at timestamptz, resolved timestamptz, description text)
    left join trailguard.sar_units u on u.event_id = ${id} and u.callsign = i.unit`);
}
