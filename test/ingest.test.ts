import { randomUUID, createHash, createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { POST } from "@/app/api/v1/telemetry/ingest/route";
import { GET as session } from "@/app/api/v1/beacon/route";
import { POST as sweep } from "@/app/api/workers/sweep/route";
import { forgetCached } from "@/lib/cached";
import { asServer, asUser } from "@/lib/db/client";
import { checkpointLogs, incidents, ingestKeys, runners, signalGaps, telemetryPoints } from "@/lib/db/schema";
import { redis } from "@/lib/redis";
import { ingest } from "@/lib/telemetry/ingest";
import { authenticateSender, issueKey, type Sender } from "@/lib/telemetry/keys";
import { readPackets } from "@/lib/telemetry/packet";
import { admin, createRace, failsWith, signUp } from "./support/fixtures";

const [MIN, HOUR] = [60_000, 3_600_000];
const STATIONS = [[14_408, 6], [26_057, 11], [40_000, 15.5], [54_077, 20], [68_154, 24.5], [82_098, 31.5]] as const;
let director: string;
let weather: Server;
/** What the weather service reports. The temperature is for 3,000 m; like the real one, it gets colder further up. */
let sky = { temperature_2m: 12, wind_speed_10m: 10, precipitation: 0 };
let weatherStatus = 200;
let weatherCalls = 0;

beforeAll(async () => {
  director = (await signUp()).id;
  weather = createServer((req, res) => {
    weatherCalls += 1;
    const heights = new URL(req.url!, "http://x").searchParams.get("elevation")!.split(",").map(Number);
    res.writeHead(weatherStatus, { "content-type": "application/json" }).end(JSON.stringify(heights.map((m) => ({ current: { time: "2026-12-23T04:00", interval: 900, ...sky, temperature_2m: sky.temperature_2m + (3000 - m) * 0.0065 } }))));
  }).listen(8390, "127.0.0.1");
});
beforeEach(async () => {
  sky = { temperature_2m: 12, wind_speed_10m: 10, precipitation: 0 };
  weatherStatus = 200;
  weatherCalls = 0;
  forgetCached();
  await redis()!.flushall();
});
afterAll(async () => { weather.close(); await admin.end(); });

/** A Rinjani race that started `hours` ago, with the demo's stations and one runner. */
async function setUp(hours: number, runner: { distance?: number; minutesAgo?: number; flatKmh?: number } = {}) {
  const now = Date.now();
  const start = now - hours * HOUR;
  const { id: eventId, route } = await createRace(director);
  await admin`update trailguard.events set start_time = ${new Date(start)}, status = 'LIVE' where id = ${eventId}`;
  for (const [i, [distance, closes]] of [...STATIONS, [route.totalDistanceM, 38] as const].entries()) {
    await admin`insert into trailguard.aid_stations (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, cot_time, location_geom)
      values (${eventId}, ${i === 6 ? "FINISH" : "AID_STATION"}, ${`Station ${i + 1}`}, ${i + 1}, ${distance}, 0, ${new Date(start + closes * HOUR)}, trailguard.point_at(${route.id}, ${distance}))`;
  }
  const seen = runner.distance === undefined ? null : new Date(now - (runner.minutesAgo ?? 1) * MIN);
  const [row] = await admin<{ id: string }[]>`
    insert into trailguard.runners (event_id, bib_number, full_name, gender, nationality, distance_along_route_m, last_seen_at, flat_kmh, last_position_geom, stay_since, stay_lat, stay_lng)
    values (${eventId}, '7', 'Test Runner', 'F', 'IDN', ${runner.distance ?? 0}, ${seen}, ${runner.flatKmh ?? null}, ${runner.distance === undefined ? null : admin`trailguard.point_at(${route.id}, ${runner.distance})`}, ${seen}, ${seen && 0}, ${seen && 0}) returning id`;
  const runnerId = row!.id;
  if (seen) await admin`update trailguard.runners set stay_lat = extensions.st_y(last_position_geom), stay_lng = extensions.st_x(last_position_geom) where id = ${runnerId}`;
  if (seen) {
    await admin`insert into trailguard.telemetry_points (runner_id, event_id, point_geom, recorded_at, distance_m, offset_m) values (${runnerId}, ${eventId}, trailguard.point_at(${route.id}, ${runner.distance!}), ${seen}, ${runner.distance!}, 0)`;
    for (const [i, [distance]] of STATIONS.entries()) if (distance <= runner.distance!) await admin`insert into trailguard.checkpoint_logs (event_id, runner_id, aid_station_id, in_time, out_time) select ${eventId}, ${runnerId}, id, ${new Date(start + (i + 1) * MIN)}, ${new Date(start + (i + 2) * MIN)} from trailguard.aid_stations where event_id = ${eventId} and sequence_order = ${i + 1}`;
  }
  const key = await asServer((tx) => issueKey(tx, eventId, runnerId));
  const sender: Sender = { keyId: randomUUID(), eventId, runner: { id: runnerId, bib: "7" } };
  /** A packet from a distance along the course, some metres to its right. */
  const at = async (time: number, distance: number, aside = 0, extra: object = {}) => {
    const [p] = await admin<{ lat: number; lng: number }[]>`
      select extensions.st_y(g::extensions.geometry) as lat, extensions.st_x(g::extensions.geometry) as lng from (
        select extensions.st_project(extensions.geography(a), ${aside}::float8, extensions.st_azimuth(extensions.geography(a), extensions.geography(b)) + pi() / 2) as g
        from trailguard.point_at(${route.id}, ${distance}) a, trailguard.point_at(${route.id}, ${Math.min(distance + 5, route.totalDistanceM)}) b) q`;
    const [exact] = p?.lat == null ? await admin<{ lat: number; lng: number }[]>`select extensions.st_y(g) as lat, extensions.st_x(g) as lng from trailguard.point_at(${route.id}, ${distance}) g` : [p];
    return { bib_number: "7", ...exact!, recorded_at: new Date(time).toISOString(), ...extra };
  };
  const send = (packets: object[], clock = now) => ingest(sender, readPackets({ packets }).packets, clock);
  const state = async () => (await asServer((tx) => tx.select().from(runners).where(eq(runners.id, runnerId))))[0]!;
  const alerts = async () => asServer((tx) => tx.select().from(incidents).where(eq(incidents.runnerId, runnerId)).orderBy(incidents.createdAt));
  const points = async () => asServer((tx) => tx.select().from(telemetryPoints).where(eq(telemetryPoints.runnerId, runnerId)).orderBy(telemetryPoints.recordedAt));
  const gaps = async () => asServer((tx) => tx.select().from(signalGaps).where(eq(signalGaps.runnerId, runnerId)));
  const visits = async () => asServer((tx) => tx.select().from(checkpointLogs).where(eq(checkpointLogs.runnerId, runnerId)).orderBy(checkpointLogs.inTime));
  return { now, start, eventId, route, runnerId, key, sender, at, send, state, alerts, points, gaps, visits };
}
const post = (key: string | null, body: unknown) => POST(new Request("https://trailguard.test/api/v1/telemetry/ingest", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: key ? { authorization: `Bearer ${key}` } : {} }));

describe("the endpoint", () => {
  test("needs a key that exists and was not revoked", async () => {
    const race = await setUp(5, { distance: 5000 });
    const packet = await race.at(race.now, 5100);
    expect((await post(null, packet)).status).toBe(401);
    expect((await post(`tg_beacon_${"x".repeat(32)}`, packet)).status).toBe(401);
    expect((await post(race.key, packet)).status).toBe(200);
    await admin`update trailguard.ingest_keys set revoked_at = now() where event_id = ${race.eventId}`;
    expect((await post(race.key, packet)).status).toBe(401);
  });
  test("answers with what the beacon shows its runner", async () => {
    const race = await setUp(5, { distance: 5000, flatKmh: 8 });
    const response = await post(race.key, { packets: [await race.at(race.now, 5100, 0, { battery_pct: 61, heart_rate: 150 })] });
    expect(await response.json()).toMatchObject({ ok: true, data: { accepted: 1, duplicates: 0, rejected: [], runners: [{ bib_number: "7", status: "RACING", next_station: { name: "Station 1", cutoff_status: "MISSED" } }] } });
    expect(await race.state()).toMatchObject({ batteryPct: 61, heartRate: 150 });
  });
  test("a beacon reports only its own runner, a gateway any runner of its race", async () => {
    const race = await setUp(5, { distance: 5000 });
    const other = { ...(await race.at(race.now, 5100)), bib_number: "8" };
    expect((await (await post(race.key, { packets: [other] })).json()).data.rejected).toMatchObject([{ index: 0, code: "WRONG_BIB" }]);
    const gateway = await asServer((tx) => issueKey(tx, race.eventId, null));
    const { data } = await (await post(gateway, { packets: [other, await race.at(race.now, 5100)] })).json();
    expect(data).toMatchObject({ accepted: 1, rejected: [{ index: 0, code: "UNKNOWN_BIB" }] });
  });
  test("refuses bad bodies without storing anything", async () => {
    const race = await setUp(5, { distance: 5000 });
    expect((await post(race.key, "{")).status).toBe(400);
    expect((await post(race.key, { packets: [] })).status).toBe(422);
    expect((await post(race.key, `{"packets":["${"x".repeat(600_000)}"]}`)).status).toBe(413);
    expect(await race.points()).toHaveLength(1);
  });
  test("limits how often a beacon may call, but never an SOS", async () => {
    const race = await setUp(5, { distance: 5000 });
    const packet = await race.at(race.now, 5100);
    const codes = [];
    for (let i = 0; i < 62; i++) codes.push((await post(race.key, packet)).status);
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    const refused = await post(race.key, packet);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post(race.key, { ...packet, recorded_at: new Date().toISOString(), is_sos: true })).status).toBe(200);
  }, 30_000);
  test("tells a beacon whose it is, and only the example race may be walked from a desk", async () => {
    const race = await setUp(5, { distance: 5000 });
    const ask = async () => (await session(new Request("https://trailguard.test/api/v1/beacon", { headers: { authorization: `Bearer ${race.key}` } }))).json();
    expect((await ask()).data).toMatchObject({ runner: { bib: "7", name: "Test Runner" }, practice: null });
    await admin`update trailguard.events set is_demo = true where id = ${race.eventId}`;
    expect((await ask()).data.practice.course).toHaveLength(race.route.elevationProfile.length);
  });
});

describe("dead zones", () => {
  test("25 silent minutes in the valley become a path along the trail, marked as reconstructed", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 25, flatKmh: 8 });
    const report = await race.send([await race.at(race.now, 33_100)]);
    expect(report.runners[0]).toMatchObject({ distance_along_route_m: expect.closeTo(33_100, -1), reconstructed_gaps: 1 });

    const guessed = (await race.points()).filter((p) => p.isInterpolated);
    expect(guessed).toHaveLength(24);
    guessed.slice(1).forEach((p, i) => expect(p.distanceM!).toBeGreaterThan(guessed[i]!.distanceM!));
    const [far] = await admin<{ m: number }[]>`select max(extensions.st_distance(extensions.geography(t.point_geom), extensions.geography(r.route_geom))) as m from trailguard.telemetry_points t join trailguard.race_routes r using (event_id) where t.runner_id = ${race.runnerId} and is_interpolated`;
    expect(far!.m).toBeLessThan(1);

    const [gap] = await race.gaps();
    expect(gap).toMatchObject({ fromM: 31_000, toM: expect.closeTo(33_100, -1) });
    expect(gap!.confidence).toBeGreaterThan(0.5);
    const [path] = await admin<{ m: number }[]>`select extensions.st_3dlength(extensions.st_transform(path_geom, 32750)) as m from trailguard.signal_gaps where runner_id = ${race.runnerId}`;
    expect(path!.m / 2100).toBeCloseTo(1, 2);
  });
  test("signals a minute apart are never reconstructed", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 6 });
    await race.send(await Promise.all([1, 2, 3, 4, 5].map((m) => race.at(race.now - (6 - m) * MIN, 31_000 + m * 90))));
    expect(await race.gaps()).toEqual([]);
    expect((await race.points()).filter((p) => p.isInterpolated)).toEqual([]);
  });
  test("when the beacon later delivers what it recorded, the recording replaces the guess", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 25, flatKmh: 8 });
    await race.send([await race.at(race.now, 33_100)]);
    // The runner had in fact stopped for a while: a guess could not know that.
    const recorded = await Promise.all(Array.from({ length: 24 }, (_, i) => race.at(race.now - (24 - i) * MIN, i < 12 ? 31_000 + i * 20 : 31_240 + (i - 12) * 155)));
    const report = await race.send(recorded);
    expect(report).toMatchObject({ accepted: 24, duplicates: 0 });
    expect(await race.gaps()).toEqual([]);
    const points = await race.points();
    expect(points.filter((p) => p.isInterpolated)).toEqual([]);
    expect(points).toHaveLength(26);
    expect((await race.state()).distanceAlongRouteM).toBeCloseTo(33_100, -1);
  });
  test("half of the recording arriving leaves only the rest reconstructed", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 30, flatKmh: 8 });
    await race.send([await race.at(race.now, 33_400)]);
    await race.send(await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => race.at(race.now - (30 - m) * MIN, 31_000 + m * 80))));
    const [gap, ...more] = await race.gaps();
    expect(more).toEqual([]);
    expect(gap!.startedAt.getTime()).toBe(race.now - 20 * MIN);
    expect(gap!.fromM).toBeCloseTo(31_800, -1);
  });
  test("a stop in the dead zone is not turned into travel", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 25 });
    await race.send([await race.at(race.now, 31_030)]);
    expect(await race.gaps()).toEqual([]);
  });
  test("a station passed in silence still gets a check-in, at a time in between", async () => {
    const race = await setUp(8, { distance: 25_000, minutesAgo: 40, flatKmh: 8 });
    await race.send([await race.at(race.now, 27_500)]);
    const passed = (await race.visits()).at(-1)!;
    expect(passed.dwellSeconds).toBe(0);
    expect(passed.inTime.getTime()).toBeGreaterThan(race.now - 40 * MIN);
    expect(passed.inTime.getTime()).toBeLessThan(race.now);
  });
});

describe("sending again", () => {
  test("a batch that was already stored changes nothing", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 25 });
    const batch = [await race.at(race.now - MIN, 32_900), await race.at(race.now, 33_000)];
    expect(await race.send(batch)).toMatchObject({ accepted: 2, duplicates: 0 });
    const before = await race.points();
    expect(await race.send(batch)).toMatchObject({ accepted: 0, duplicates: 2 });
    const what = (points: typeof before) => points.map((p) => [p.recordedAt, p.isInterpolated, p.distanceM]);
    expect(what(await race.points())).toEqual(what(before));
    expect(await race.gaps()).toHaveLength(1);
  });
  test("requests for one runner at the same moment do not trip over each other", async () => {
    const race = await setUp(8, { distance: 31_000, minutesAgo: 12 });
    const packets = await Promise.all(Array.from({ length: 10 }, (_, i) => race.at(race.now - (10 - i) * MIN, 31_100 + i * 80)));
    await Promise.all(packets.map((p) => race.send([p])));
    expect((await race.points()).filter((p) => !p.isInterpolated)).toHaveLength(11);
    expect((await race.points()).filter((p) => p.isInterpolated)).toEqual([]);
    expect((await race.state()).distanceAlongRouteM).toBeCloseTo(31_820, -1);
  });
  test("packets from the future or before the start are refused one by one", async () => {
    const race = await setUp(2, { distance: 5000 });
    const report = await race.send([await race.at(race.now + 10 * MIN, 5200), await race.at(race.start - MIN, 100), await race.at(race.now, 5100)]);
    expect(report.accepted).toBe(1);
    expect(report.rejected.map((r) => [r.index, r.code])).toEqual([[0, "IN_THE_FUTURE"], [1, "BEFORE_START"]]);
  });
  test("a race that is over takes no more positions", async () => {
    const race = await setUp(8, { distance: 31_000 });
    await admin`update trailguard.events set status = 'COMPLETED' where id = ${race.eventId}`;
    expect((await post(race.key, await race.at(race.now, 31_100))).status).toBe(409);
  });
});

describe("off course", () => {
  test("85 m aside raises an alert, coming back closes it", async () => {
    const race = await setUp(5, { distance: 7000 });
    await race.send([await race.at(race.now, 7060, 85)]);
    expect(await race.state()).toMatchObject({ status: "OFF_COURSE" });
    expect(await race.alerts()).toMatchObject([{ type: "OFF_COURSE", status: "OPEN", severity: "HIGH", description: expect.stringMatching(/^\d\d m from the trail near km 7\.\d\.$/) }]);
    await race.send([await race.at(race.now + 20_000, 7090, 110)], race.now + 20_000);
    expect(await race.alerts()).toHaveLength(1);
    await race.send([await race.at(race.now + 40_000, 7120, 5)], race.now + 40_000);
    expect(await race.state()).toMatchObject({ status: "RACING" });
    expect(await race.alerts()).toMatchObject([{ status: "RESOLVED", resolvedBy: null }]);
  });
  test("an alert someone was sent out for stays until a person closes it", async () => {
    const race = await setUp(5, { distance: 7000 });
    await race.send([await race.at(race.now, 7060, 85)]);
    await admin`with u as (insert into trailguard.sar_units (event_id, callsign, unit_type, current_geom) values (${race.eventId}, 'SAR-1', 'MEDIC', trailguard.point_at(${race.route.id}, 1)) returning id) update trailguard.incidents set status = 'DISPATCHED', dispatched_at = now(), arrival_eta = now(), assigned_sar_id = u.id from u where runner_id = ${race.runnerId}`;
    await race.send([await race.at(race.now + 40_000, 7120)], race.now + 40_000);
    expect(await race.alerts()).toMatchObject([{ status: "DISPATCHED" }]);
  });
});

describe("stopped runners and the weather", () => {
  /** Stands still for some minutes, reporting every two. */
  const stand = async (distance: number, minutes: number) => {
    const race = await setUp(6, { distance, minutesAgo: minutes + 1 });
    await race.send(await Promise.all(Array.from({ length: minutes / 2 + 1 }, (_, i) => race.at(race.now - (minutes - 2 * i) * MIN, distance + (i % 2) * 8))));
    return race;
  };
  test("18 minutes on one spot at 3,000 m in the cold is a hypothermia risk", async () => {
    sky = { temperature_2m: 2, wind_speed_10m: 35, precipitation: 0.5 };
    const race = await stand(16_100, 18);
    expect(await race.state()).toMatchObject({ status: "HYPOTHERMIA_RISK" });
    const [alert] = await race.alerts();
    expect(alert).toMatchObject({ type: "HYPOTHERMIA_RISK", severity: "CRITICAL" });
    expect(alert!.description).toMatch(/Has not moved for 19 min at 3,\d{3} m\. Feels like -?\d+°C, wind 35 km\/h, 2\.0 mm of rain an hour\. Risk score \d+ of 100\./);
  });
  test("the same stop in the warm valley is only not moving, and walking on closes it", async () => {
    const race = await stand(44_000, 18);
    expect(await race.alerts()).toMatchObject([{ type: "STATIONARY_DANGER", status: "OPEN" }]);
    await race.send([await race.at(race.now + 3 * MIN, 44_200)], race.now + 3 * MIN);
    expect(await race.alerts()).toMatchObject([{ status: "RESOLVED" }]);
    expect(await race.state()).toMatchObject({ status: "RACING" });
  });
  test("resting at an aid station is not an alert, however long and cold", async () => {
    sky = { temperature_2m: 1, wind_speed_10m: 40, precipitation: 1 };
    const race = await stand(14_408, 30);
    expect(await race.alerts()).toEqual([]);
    expect(await race.state()).toMatchObject({ status: "AT_AID_STATION" });
  });
  test("losing over 45 % of the usual pace high up in the cold is noticed before they stop", async () => {
    sky = { temperature_2m: 3, wind_speed_10m: 20, precipitation: 0 };
    const race = await setUp(9, { distance: 22_000, minutesAgo: 101 });
    // Down from 2,700 m is too easy to be slow by accident: 1 m/s for 80 minutes on the rim traverse, then a quarter of it.
    await admin`update trailguard.runners set distance_along_route_m = 14700 where id = ${race.runnerId}`;
    await admin`update trailguard.telemetry_points set distance_m = 14700, point_geom = trailguard.point_at(${race.route.id}, 14700) where runner_id = ${race.runnerId}`;
    const packets = Array.from({ length: 51 }, (_, i) => race.at(race.now - (100 - 2 * i) * MIN, 14_700 + Math.min(i, 40) * 60 + Math.max(0, i - 40) * 11));
    await race.send(await Promise.all(packets));
    expect((await race.alerts()).filter((a) => a.type !== "PROJECTED_COT_MISS")).toMatchObject([{ type: "HYPOTHERMIA_RISK", description: expect.stringMatching(/^Pace down \d\d% at 3,\d{3} m\./) }]);
  });
  test("moving on does not close a cold risk; a person does, and then it stays quiet for a while", async () => {
    sky = { temperature_2m: 2, wind_speed_10m: 35, precipitation: 0 };
    const race = await stand(16_100, 20);
    await race.send([await race.at(race.now + 4 * MIN, 16_250)], race.now + 4 * MIN);
    expect(await race.alerts()).toMatchObject([{ status: "OPEN" }]);
    await admin`update trailguard.incidents set status = 'RESOLVED', resolved_at = ${new Date(race.now + 5 * MIN)}, resolved_by = ${director} where runner_id = ${race.runnerId}`;
    const standing = async (from: number, to: number) => { for (let m = from; m <= to; m += 4) await race.send([await race.at(race.now + m * MIN, 16_250)], race.now + m * MIN); };
    await standing(6, 30);
    expect(await race.alerts()).toHaveLength(1);
    await standing(34, 38);
    expect(await race.alerts()).toHaveLength(2);
  }, 30_000);
  test("weather is asked for once in 15 minutes, and positions are stored without it", async () => {
    const race = await setUp(6, { distance: 16_100, minutesAgo: 20 });
    for (let i = 0; i < 3; i++) await race.send([await race.at(race.now - (3 - i) * MIN, 16_100)]);
    expect(weatherCalls).toBe(1);
    forgetCached();
    await redis()!.flushall();
    weatherStatus = 503;
    expect(await race.send([await race.at(race.now, 16_100)])).toMatchObject({ accepted: 1 });
    expect(await race.alerts()).toMatchObject([{ type: "STATIONARY_DANGER" }]);
  });
});

describe("SOS", () => {
  test("is raised at once, also without a position", async () => {
    const race = await setUp(7, { distance: 17_700, minutesAgo: 6 });
    const report = await race.send([{ bib_number: "7", recorded_at: new Date(race.now).toISOString(), is_sos: true, battery_pct: 9 }]);
    expect(report).toMatchObject({ accepted: 1, runners: [{ status: "SOS_EMERGENCY" }] });
    expect(await race.alerts()).toMatchObject([{ type: "SOS_EMERGENCY", severity: "CRITICAL", description: "The runner asked for help. No GPS fix: position is from 6 min before. Battery 9%." }]);
    const [where] = await admin<{ m: number }[]>`select extensions.st_distance(extensions.geography(i.incident_geom), extensions.geography(trailguard.point_at(${race.route.id}, 17700))) as m from trailguard.incidents i where runner_id = ${race.runnerId}`;
    expect(where!.m).toBeLessThan(1);
  });
  test("outranks everything, survives further positions, and asking twice is one emergency", async () => {
    const race = await setUp(7, { distance: 7000 });
    await race.send([await race.at(race.now, 7060, 90, { is_sos: true })]);
    await race.send([await race.at(race.now + 20_000, 7100, 0, { is_sos: true })], race.now + 20_000);
    await race.send([await race.at(race.now + 40_000, 7140)], race.now + 40_000);
    expect(await race.state()).toMatchObject({ status: "SOS_EMERGENCY" });
    expect((await race.alerts()).filter((a) => a.type === "SOS_EMERGENCY")).toMatchObject([{ status: "OPEN" }]);
  });
});

describe("a whole race", () => {
  test("100 km with a signal every ten minutes: right distance at both turnarounds, every check-in, and a finish", async () => {
    const race = await setUp(30);
    const speed = 1.05; // m/s, 26.5 hours
    // Through the start again, too: it is the same place as the finish.
    for (let hour = 0; hour < 27; hour += 3) {
      const batch = [];
      for (let m = hour * 60 + 1; m < (hour + 3) * 60; m += 10) if (m * 60 * speed <= race.route.totalDistanceM + 600) batch.push(m);
      const packets = await Promise.all(batch.map((m) => race.at(race.start + m * MIN, Math.min(m * 60 * speed, race.route.totalDistanceM), 0)));
      if (packets.length) await race.send(packets);
      if (hour === 0) expect(await race.state()).toMatchObject({ status: "RACING" });
    }
    const errors = (await race.points()).filter((p) => !p.isInterpolated).map((p) => Math.abs(p.distanceM! - Math.min(((p.recordedAt.getTime() - race.start) / 1000) * speed, race.route.totalDistanceM)));
    expect(errors.length).toBeGreaterThan(150);
    // Right after a turnaround, 300 m short of it and 300 m past it are the same spot, and ten minutes leave room for
    // both. One such point may be read the wrong way; the next one has to put it right.
    expect(errors.filter((e) => e > 60).length).toBeLessThanOrEqual(1);
    expect(Math.max(...errors)).toBeLessThan(400);
    const visits = await race.visits();
    expect(visits).toHaveLength(7);
    visits.forEach((v, i) => expect(Math.abs((v.inTime.getTime() - race.start) / 1000 - ([...STATIONS.map(([d]) => d), race.route.totalDistanceM][i]! / speed))).toBeLessThan(11 * 60));
    expect(await race.state()).toMatchObject({ status: "FINISHED" });
    expect((await race.alerts()).filter((a) => a.type === "OFF_COURSE")).toEqual([]);
  }, 60_000);
});

describe("cut-offs", () => {
  test("a runner who will be late raises one alert, and catching up closes it", async () => {
    const race = await setUp(9.5, { distance: 21_500, minutesAgo: 2, flatKmh: 3 });
    await race.send([await race.at(race.now, 21_560)]);
    expect(await race.state()).toMatchObject({ projectedNextCotStatus: "MISSED" });
    expect(await race.alerts()).toMatchObject([{ type: "PROJECTED_COT_MISS", severity: "MEDIUM", description: expect.stringMatching(/^Expected at Station 2 \d+ min after it closes\.$/) }]);
    await race.send([await race.at(race.now + 40 * MIN, 25_900)], race.now + 40 * MIN);
    expect(await race.state()).toMatchObject({ projectedNextCotStatus: "ON_TRACK" });
    expect((await race.alerts())[0]).toMatchObject({ status: "RESOLVED" });
  });
});

describe("the sweep", () => {
  const b64 = (data: string | Buffer) => Buffer.from(data).toString("base64url");
  const signed = (key = "sig_current") => {
    const now = Math.floor(Date.now() / 1000);
    const head = `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify({ iss: "Upstash", sub: "https://trailguard.test/api/workers/sweep", exp: now + 300, nbf: now - 5, iat: now, jti: "1", body: b64(createHash("sha256").update("{}").digest()) }))}`;
    return new Request("https://trailguard.test/api/workers/sweep", { method: "POST", body: "{}", headers: { "upstash-signature": `${head}.${createHmac("sha256", key).update(head).digest("base64url")}` } });
  };
  test("only runs for QStash", async () => {
    expect((await sweep(new Request("https://trailguard.test/api/workers/sweep", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await sweep(signed("someone-else"))).status).toBe(401);
  });
  test("a silent runner whose station closed is reported once", async () => {
    const race = await setUp(12, { distance: 20_000, minutesAgo: 200 });
    expect((await sweep(signed())).status).toBe(200);
    await sweep(signed());
    expect(await race.alerts()).toMatchObject([{ type: "PROJECTED_COT_MISS", description: "Station 2 has closed and this runner has not checked in." }]);
    expect(await race.state()).toMatchObject({ projectedNextCotStatus: "MISSED" });
  });
  test("starts races on time and ends them after the last cut-off", async () => {
    const [soon, old] = [await setUp(0.1), await setUp(39.5, { distance: 90_000 })];
    await admin`update trailguard.events set status = 'UPCOMING' where id = ${soon.eventId}`;
    await sweep(signed());
    const rows = await admin<{ id: string; status: string }[]>`select id, status from trailguard.events where id in (${soon.eventId}, ${old.eventId})`;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [soon.eventId]: "LIVE", [old.eventId]: "COMPLETED" });
  });
});

describe("who may see and change what", () => {
  test("organizers manage keys without ever reading a hash; strangers see nothing", async () => {
    const race = await setUp(5, { distance: 5000 });
    const stranger = (await signUp()).id;
    const list = (user: string) => asUser(user, (tx) => tx.select({ id: ingestKeys.id, prefix: ingestKeys.keyPrefix }).from(ingestKeys).where(eq(ingestKeys.eventId, race.eventId)));
    expect(await list(director)).toHaveLength(1);
    expect(await list(stranger)).toEqual([]);
    expect(await failsWith(asUser(director, (tx) => tx.select({ h: ingestKeys.keyHash }).from(ingestKeys)))).toBe("42501");
    expect(await failsWith(asUser(stranger, (tx) => issueKey(tx, race.eventId, race.runnerId)))).toBe("42501");
    const key = await asUser(director, (tx) => issueKey(tx, race.eventId, race.runnerId));
    expect((await authenticateSender(`Bearer ${key}`)).runner?.bib).toBe("7");
  });
  test("an organizer closes alerts but cannot rewrite positions, distances or check-ins", async () => {
    const race = await setUp(5, { distance: 7000 });
    await race.send([await race.at(race.now, 7060, 85)]);
    await asUser(director, (tx) => tx.update(incidents).set({ status: "RESOLVED", resolvedAt: new Date(), resolvedBy: director }).where(eq(incidents.runnerId, race.runnerId)));
    expect(await race.alerts()).toMatchObject([{ status: "RESOLVED" }]);
    expect(await failsWith(asUser(director, (tx) => tx.update(incidents).set({ description: "Nothing happened" })))).toBe("42501");
    expect(await failsWith(asUser(director, (tx) => tx.update(runners).set({ distanceAlongRouteM: 1 })))).toBe("42501");
    expect(await failsWith(asUser(director, (tx) => tx.delete(checkpointLogs)))).toBe("42501");
    expect(await failsWith(asUser(director, (tx) => tx.delete(telemetryPoints)))).toBe("42501");
  });
});
