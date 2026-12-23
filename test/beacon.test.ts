import "fake-indexeddb/auto";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as session } from "@/app/api/v1/beacon/route";
import { POST as ingestRoute } from "@/app/api/v1/telemetry/ingest/route";
import { Beacon } from "@/lib/beacon/engine";
import { positionAt, walk } from "@/lib/beacon/practice";
import { countWaiting, enqueue, waiting, type BeaconPacket } from "@/lib/beacon/queue";
import { sync } from "@/lib/beacon/sync";
import { forgetCached } from "@/lib/cached";
import { asServer } from "@/lib/db/client";
import { incidents, runners, signalGaps, telemetryPoints } from "@/lib/db/schema";
import { profileOf } from "@/lib/geo/distance";
import { flatMetres } from "@/lib/geo/effort";
import { redis } from "@/lib/redis";
import { issueKey } from "@/lib/telemetry/keys";
import { admin, createRace, RINJANI, signUp } from "./support/fixtures";

let n = 0;
let bib = "";
const beacons: Beacon[] = [];
beforeEach(async () => { bib = `T-${++n}`; forgetCached(); await redis()!.flushall(); });
afterEach(() => { for (const b of beacons.splice(0)) b.close(); });
afterAll(() => admin.end());

const packet = (minute: number, extra: Partial<BeaconPacket> = {}): BeaconPacket => ({ bib_number: bib, lat: -8.36, lng: 116.5, recorded_at: new Date(Date.UTC(2026, 11, 23, 4, minute)).toISOString(), is_sos: false, ...extra });
const ok = (rejected: { message: string }[] = []) => Response.json({ ok: true, data: { runners: [{ status: "RACING", distance_along_route_m: 1, reconstructed_gaps: 1, next_station: null }], rejected } });
/** A server that answers what it is told to, and remembers what it got. */
function server(...answers: (() => Response)[]) {
  const got: BeaconPacket[][] = [];
  const send = (async (_url: string, init: RequestInit) => {
    got.push((JSON.parse(init.body as string) as { packets: BeaconPacket[] }).packets);
    return (answers[got.length - 1] ?? answers.at(-1) ?? ok)();
  }) as unknown as typeof fetch;
  return { got, send };
}

describe("delivery", () => {
  test("a call for help goes first and alone, the rest follows oldest first", async () => {
    for (const m of [1, 2, 3]) await enqueue(packet(m));
    await enqueue(packet(4, { is_sos: true }));
    const { got, send } = server(() => ok());
    expect(await sync(bib, "key", send)).toMatchObject({ kind: "sent", sent: 4, report: { reconstructed_gaps: 2 } });
    expect(got.map((batch) => batch.map((p) => new Date(p.recorded_at).getUTCMinutes()))).toEqual([[4], [1, 2, 3]]);
    expect(await countWaiting(bib)).toBe(0);
  });
  test("nothing leaves the phone before the server has it", async () => {
    await enqueue(packet(1));
    const lost = (() => { throw new TypeError("network"); }) as unknown as typeof fetch;
    expect(await sync(bib, "key", lost)).toMatchObject({ kind: "waiting", reason: "no-signal" });
    expect(await sync(bib, "key", server(() => new Response("oops", { status: 500 })).send)).toMatchObject({ kind: "waiting", reason: "busy" });
    // What a hotel's login page answers.
    expect(await sync(bib, "key", server(() => new Response("<html>Log in to the wifi", { status: 200 })).send)).toMatchObject({ kind: "waiting", reason: "no-signal" });
    expect(await countWaiting(bib)).toBe(1);
  });
  test("waits as long as the server asks, and stops for good when the link was replaced", async () => {
    await enqueue(packet(1));
    expect(await sync(bib, "key", server(() => new Response("{}", { status: 429, headers: { "retry-after": "42" } })).send)).toEqual({ kind: "waiting", reason: "busy", retryMs: 42_000 });
    expect(await sync(bib, "key", server(() => Response.json({ ok: false, error: { message: "Ask for a new link." } }, { status: 401 })).send)).toEqual({ kind: "stopped", message: "Ask for a new link." });
    expect(await countWaiting(bib)).toBe(1);
  });
  test("a long day in a dead zone is sent in several requests", async () => {
    for (let i = 0; i < 450; i++) await enqueue(packet(i));
    const { got, send } = server(() => ok());
    await sync(bib, "key", send);
    expect(got.map((b) => b.length)).toEqual([200, 200, 50]);
  });
  test("refused positions are dropped, and the reason is kept", async () => {
    await enqueue(packet(1));
    expect(await sync(bib, "key", server(() => ok([{ message: "Too early." }])).send)).toMatchObject({ kind: "sent", refused: "Too early." });
    expect(await countWaiting(bib)).toBe(0);
  });
});

describe("the practice walk", () => {
  const profile = profileOf(RINJANI);
  test("covers an hour of flat walking in an hour, however steep it is", () => {
    const end = walk(profile, 20_000, 3600, 7);
    expect(flatMetres(profile, 20_000, end)).toBeCloseTo(7000, -2);
    expect(end - 20_000).toBeLessThan(6000);
  });
  test("stops at the finish", () => expect(walk(profile, 99_900, 86_400, 7)).toBe(profile.at(-1)!.dist_m));
  test("a position can be moved off the trail", () => {
    const [on, off] = [positionAt(profile, 30_000), positionAt(profile, 30_000, 85)];
    expect(Math.hypot((off.lat - on.lat) * 111_195, (off.lng - on.lng) * 111_195 * Math.cos((on.lat * Math.PI) / 180))).toBeCloseTo(85, 0);
  });
});

/** The beacon against the real endpoints and database, in the example race. */
async function field(minutesSilent: number) {
  const { id: eventId, route } = await createRace((await signUp()).id);
  const start = new Date(Date.now() - 6 * 3_600_000);
  await admin`update trailguard.events set is_demo = true, status = 'LIVE', start_time = ${start} where id = ${eventId}`;
  await admin`insert into trailguard.aid_stations (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, cot_time, location_geom) values (${eventId}, 'FINISH', 'Finish', 1, ${route.totalDistanceM}, 0, ${new Date(start.getTime() + 38 * 3_600_000)}, trailguard.point_at(${route.id}, ${route.totalDistanceM}))`;
  const seen = new Date(Date.now() - minutesSilent * 60_000);
  const [runner] = await admin<{ id: string }[]>`insert into trailguard.runners (event_id, bib_number, full_name, gender, nationality, distance_along_route_m, last_seen_at, flat_kmh, last_position_geom)
    values (${eventId}, ${bib}, 'Test Runner', 'F', 'IDN', 20000, ${seen}, 7, trailguard.point_at(${route.id}, 20000)) returning id`;
  await admin`insert into trailguard.telemetry_points (runner_id, event_id, point_geom, recorded_at, distance_m, offset_m) values (${runner!.id}, ${eventId}, trailguard.point_at(${route.id}, 20000), ${seen}, 20000, 0)`;
  const key = await asServer((tx) => issueKey(tx, eventId, runner!.id));
  const net = { up: true };
  const send = (async (url: string, init: RequestInit = {}) => {
    if (!net.up) throw new TypeError("network");
    const request = new Request(`https://trailguard.test${url}`, init);
    return url.endsWith("/beacon") ? session(request) : ingestRoute(request);
  }) as unknown as typeof fetch;
  const make = () => { const b = new Beacon(bib, send); beacons.push(b); return b; };
  const read = async () => asServer(async (tx) => ({
    runner: (await tx.select().from(runners).where(eq(runners.id, runner!.id)))[0]!,
    gaps: await tx.select().from(signalGaps).where(eq(signalGaps.runnerId, runner!.id)),
    alerts: await tx.select().from(incidents).where(eq(incidents.runnerId, runner!.id)),
    points: await tx.select().from(telemetryPoints).where(eq(telemetryPoints.runnerId, runner!.id)).orderBy(asc(telemetryPoints.recordedAt)),
  }));
  return { key, net, make, read, eventId };
}

describe("the beacon", () => {
  test("its first signal after 28 silent minutes has the way in between reconstructed", async () => {
    const race = await field(28);
    const beacon = race.make();
    await beacon.open(race.key);
    expect(beacon.snapshot()).toMatchObject({ phase: "ready", link: "ok", session: { runner: { name: "Test Runner" } } });
    beacon.start();
    await vi.waitFor(() => expect(beacon.snapshot()).toMatchObject({ waiting: 0, reconstructed: 1, report: { status: "RACING" } }), 5000);
    const { gaps, runner } = await race.read();
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.confidence).toBeGreaterThan(0.8);
    expect(runner.distanceAlongRouteM).toBeCloseTo(beacon.snapshot().practice.distance!, -2);
  });
  test("an SOS tapped without signal is stored, survives closing the page, and arrives with the first signal", async () => {
    const race = await field(1);
    const first = race.make();
    await first.open(race.key);
    race.net.up = false;
    await first.callForHelp();
    await vi.waitFor(() => expect(first.snapshot()).toMatchObject({ link: "no-signal", sos: { delivered: false } }));
    first.close();
    expect((await waiting(bib)).filter((s) => s.packet.is_sos)).toHaveLength(1);

    // Opened again without signal and without the key in the address: the phone remembers both.
    const second = race.make();
    await second.open("");
    expect(second.snapshot()).toMatchObject({ phase: "ready", sos: { delivered: false } });
    race.net.up = true;
    await second.flush();
    await vi.waitFor(() => expect(second.snapshot()).toMatchObject({ waiting: 0, sos: { delivered: true } }));
    expect(await race.read()).toMatchObject({ runner: { status: "SOS_EMERGENCY" }, alerts: [{ type: "SOS_EMERGENCY", severity: "CRITICAL" }] });
  });
  test("an SOS from a phone whose clock is an hour ahead is accepted", async () => {
    const race = await field(1);
    await enqueue({ ...packet(0, { is_sos: true }), lat: null as never, lng: null as never, recorded_at: new Date(Date.now() + 3_600_000).toISOString() });
    const beacon = race.make();
    await beacon.open(race.key);
    await vi.waitFor(() => expect(beacon.snapshot().waiting).toBe(0));
    expect((await race.read()).runner.status).toBe("SOS_EMERGENCY");
  });
  test("switched to no signal, positions pile up; switched back, they all arrive and nothing is guessed", async () => {
    const race = await field(1);
    const beacon = race.make();
    await beacon.open(race.key);
    beacon.setPractice({ muted: true });
    beacon.start();
    await vi.waitFor(() => expect(beacon.snapshot()).toMatchObject({ waiting: 1, link: "no-signal" }));
    beacon.setPractice({ muted: false });
    await vi.waitFor(() => expect(beacon.snapshot()).toMatchObject({ waiting: 0, link: "ok" }));
    expect((await race.read()).points.every((p) => !p.isInterpolated)).toBe(true);
  });
  test("goes on tracking when the page is opened again, unless the runner stopped it", async () => {
    const race = await field(1);
    const first = race.make();
    await first.open(race.key);
    first.start();
    await vi.waitFor(() => expect(first.snapshot().deliveredAt).not.toBeNull(), 5000);
    first.close();
    race.net.up = false;
    const second = race.make();
    await second.open("");
    expect(second.snapshot()).toMatchObject({ tracking: true, practice: { distance: expect.any(Number) } });
    second.pause();
    await vi.waitFor(async () => { const third = race.make(); await third.open(""); expect(third.snapshot().tracking).toBe(false); });
  });
  test("walking 85 m aside tells the runner, too", async () => {
    const race = await field(1);
    const beacon = race.make();
    await beacon.open(race.key);
    beacon.setPractice({ aside: true });
    beacon.start();
    await vi.waitFor(() => expect(beacon.snapshot().report?.status).toBe("OFF_COURSE"), 5000);
  });
  test("a replaced link stops the beacon with the reason, and no link at all says so", async () => {
    const race = await field(1);
    await admin`update trailguard.ingest_keys set revoked_at = now() where event_id = ${race.eventId}`;
    const beacon = race.make();
    await beacon.open(race.key);
    expect(beacon.snapshot()).toMatchObject({ phase: "stopped", message: expect.stringContaining("new beacon link") });
    const none = new Beacon("NOBODY");
    await none.open("");
    expect(none.snapshot().phase).toBe("no-key");
  });
});
