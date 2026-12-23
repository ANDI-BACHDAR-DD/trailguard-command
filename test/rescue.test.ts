import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { asServer, asUser } from "@/lib/db/client";
import { incidents, runners, sarUnits } from "@/lib/db/schema";
import { DEMO_EVENT_ID } from "@/lib/demo/data";
import { seedDemo } from "@/lib/demo/seed";
import { climbBetween } from "@/lib/geo/effort";
import { travelSeconds } from "@/lib/geo/course";
import { buildNetwork, quickestWay, type Vertex } from "@/lib/geo/network";
import { loadCourse, loadLive, loadMedical, loadTrack } from "@/lib/race/command";
import { dispatch, intercepts, recall } from "@/lib/race/rescue";
import { addUnit, removeRunner, removeUnit, resolveIncident, withdrawRunner } from "@/lib/race/setup";
import { admin, createRace, failsWith, signUp } from "./support/fixtures";

const pace = { flatKmh: 6, offTrailKmh: 1.5 };
const M = 1 / 111_320;
/** A course drawn in metres east and north of the equator, where one degree is the same both ways. */
const course = (...points: [x: number, y: number, ele: number][]): Vertex[] => {
  let m = 0;
  return points.map(([x, y, ele], i) => {
    if (i) { const [a, b, c] = points[i - 1]!; m += Math.hypot(x - a, y - b, ele - c); }
    return [x * M, (y * 111_320 * M) / 110_574 * 1, ele, m] as const;
  });
};
const at = (x: number, y: number) => ({ lng: x * M, lat: y / 110_574 });

describe("the way along the trail", () => {
  test("on a flat straight course it takes distance over speed, either way", () => {
    const net = buildNetwork(course([0, 0, 0], [500, 0, 0], [1000, 0, 0], [3000, 0, 0]));
    const there = quickestWay(net, at(200, 0), at(2200, 0), pace);
    expect(there.distance).toBeCloseTo(2000, 0);
    expect(there.seconds).toBeCloseTo((2000 / 6) * 3.6, 0);
    expect(quickestWay(net, at(2200, 0), at(200, 0), pace).seconds).toBeCloseTo(there.seconds, 0);
  });
  test("between two places on one straight piece it does not go to its ends first", () => {
    const net = buildNetwork(course([0, 0, 0], [1000, 0, 0], [2000, 0, 0]));
    expect(quickestWay(net, at(300, 0), at(400, 0), pace)).toMatchObject({ distance: expect.closeTo(100, 0), climb: 0 });
  });
  test("up takes longer than down", () => {
    const net = buildNetwork(course([0, 0, 0], [500, 0, 125], [1000, 0, 250]));
    const [up, down] = [quickestWay(net, at(0, 0), at(1000, 0), pace), quickestWay(net, at(1000, 0), at(0, 0), pace)];
    expect(up.seconds).toBeGreaterThan(down.seconds * 1.3);
    expect([up.climb, down.climb]).toEqual([250, 0]);
  });
  test("where the course comes back over its own trail, a unit steps across instead of walking the whole loop", () => {
    // 5 km out and back on a path 6 m beside the first, then on to somewhere else.
    const net = buildNetwork(course([0, 0, 0], [1000, 0, 0], [5000, 0, 0], [5000, 6, 0], [1000, 6, 0], [0, 6, 0], [0, -2000, 0]));
    const way = quickestWay(net, at(900, 0), at(200, 6), pace);
    expect(way.distance).toBeGreaterThan(690);
    expect(way.distance).toBeLessThan(730);
  });
  test("a trail that only passes underneath is not a shortcut", () => {
    const net = buildNetwork(course([0, 0, 0], [1000, 0, 0], [1000, 500, 100], [500, 500, 100], [500, -500, 100]));
    expect(quickestWay(net, at(400, 0), at(500, 100), pace).distance).toBeGreaterThan(1500);
  });
  test("walking to the trail and from it costs time at off-trail speed", () => {
    const net = buildNetwork(course([0, 0, 0], [1000, 0, 0], [2000, 0, 0]));
    const way = quickestWay(net, at(100, 0), at(1100, 85), pace);
    expect(way.offTrail).toBeCloseTo(85, 0);
    expect(way.seconds).toBeCloseTo((1000 / 6) * 3.6 + (85 / 1.5) * 3.6, 0);
  });
});

let [owner, stranger] = ["", ""];
beforeAll(async () => {
  [owner, stranger] = [(await signUp()).id, (await signUp()).id];
  // Its id is fixed, and another file may have built one for another owner.
  await admin`delete from trailguard.events where id = ${DEMO_EVENT_ID}`;
  // The race starts on the half hour, so positions depend on the time. Fixed, so that they do not.
  await seedDemo({ ownerId: owner, now: new Date("2026-12-23T06:10:00Z") });
});
// Other files build the demo race themselves, and its id is fixed.
afterAll(async () => { await admin`delete from trailguard.events where id = ${DEMO_EVENT_ID}`; await admin.end(); });
const unit = async (callsign: string) => (await admin<{ id: string; status: string; m: number; lat: number }[]>`select id, status, current_distance_m as m, extensions.st_y(current_geom) as lat from trailguard.sar_units where event_id = ${DEMO_EVENT_ID} and callsign = ${callsign}`)[0]!;
const alertOf = async (bib: string) => (await loadLive(owner, DEMO_EVENT_ID)).alerts.find((a) => a.runnerId === (idOf.get(bib)))!;
const idOf = new Map<string, string>();
beforeAll(async () => { for (const r of await admin<{ id: string; bib: string }[]>`select id, bib_number as bib from trailguard.runners where event_id = ${DEMO_EVENT_ID}`) idOf.set(r.bib, r.id); });

describe("on Rinjani", () => {
  test("the two passes of the lake camp are one place, and the way there agrees with the runners' own projection", async () => {
    const { route } = (await loadCourse(owner, DEMO_EVENT_ID))!;
    const net = buildNetwork(route.vertices);
    const place = (m: number) => { const v = route.vertices.reduce((a, b) => (Math.abs(b[3] - m) < Math.abs(a[3] - m) ? b : a)); return { lng: v[0], lat: v[1], m: v[3] }; };
    expect(quickestWay(net, place(26_057), place(82_098), pace).distance).toBeLessThan(200);
    // Between the lake and Torean nothing is shorter than the course itself, at Tobler speed.
    const [a, b] = [place(27_000), place(36_000)];
    const way = quickestWay(net, a, b, pace);
    expect(way.distance).toBeCloseTo(b.m - a.m, -2.5);
    expect(way.seconds / travelSeconds(route.profile, a.m, b.m, 6, 0)).toBeGreaterThan(0.85);
    expect(way.seconds / travelSeconds(route.profile, a.m, b.m, 6, 0)).toBeLessThan(1.15);
    expect(Math.abs(way.climb - climbBetween(route.profile, a.m, b.m))).toBeLessThan(120);
  });
  test("a way is found in a few milliseconds", async () => {
    const { route } = (await loadCourse(owner, DEMO_EVENT_ID))!;
    const net = buildNetwork(route.vertices);
    const start = performance.now();
    for (let i = 0; i < 20; i++) quickestWay(net, { lng: route.vertices[i * 50]![0], lat: route.vertices[i * 50]![1] }, { lng: route.vertices[1500]![0], lat: route.vertices[1500]![1] }, pace);
    expect((performance.now() - start) / 20).toBeLessThan(50);
  });
  test("offers the two units that arrive first, soonest first", async () => {
    const alert = await alertOf("100K-008");
    expect(alert).toMatchObject({ type: "STATIONARY_DANGER", status: "OPEN" });
    const { options, busy } = await intercepts(owner, alert.id);
    expect(busy).toBe(0);
    expect(options).toHaveLength(2);
    expect(options[0]!.seconds).toBeLessThanOrEqual(options[1]!.seconds);
    expect(options[0]!.seconds).toBeGreaterThan(900);
    for (const o of options) expect(o.path.at(-1)![1]).toBeCloseTo(alert.lat!, 5);
  });
  test("sending, calling back and closing keep the unit's own status true", async () => {
    const alert = await alertOf("100K-008");
    const alpha = await unit("SAR-ALPHA-1");
    const { eta } = await dispatch(owner, alert.id, alpha.id);
    expect(eta.getTime()).toBeGreaterThan(Date.now() + 900_000);
    expect(await alertOf("100K-008")).toMatchObject({ status: "DISPATCHED", unit: "SAR-ALPHA-1", eta: eta.toISOString() });
    expect((await unit("SAR-ALPHA-1")).status).toBe("DISPATCHED");
    expect((await intercepts(owner, alert.id)).options.map((o) => o.callsign)).toEqual(["SAR-ALPHA-1"]);
    await expect(dispatch(owner, alert.id, (await unit("SAR-BRAVO-2")).id)).rejects.toMatchObject({ code: "ALREADY_SENT" });
    await expect(dispatch(owner, (await alertOf("100K-021")).id, alpha.id)).rejects.toMatchObject({ code: "UNIT_BUSY" });

    await recall(owner, alert.id);
    expect(await unit("SAR-ALPHA-1")).toEqual(alpha);
    expect(await alertOf("100K-008")).toMatchObject({ status: "OPEN", unit: null, eta: null });

    await dispatch(owner, alert.id, alpha.id);
    await resolveIncident(owner, alert.id);
    const [runner] = await asServer((tx) => tx.select().from(runners).where(eq(runners.id, alert.runnerId)));
    // Afterwards the unit is where the runner was.
    expect(await unit("SAR-ALPHA-1")).toMatchObject({ status: "AVAILABLE", m: runner!.distanceAlongRouteM, lat: alert.lat });
  });
  test("one unit cannot be promised to two alerts at the same moment", async () => {
    const raise = (bib: string) => admin<{ id: string }[]>`insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom) select ${DEMO_EVENT_ID}, id, 'OFF_COURSE', 'HIGH', 'x', last_position_geom from trailguard.runners where id = ${idOf.get(bib)!} returning id`;
    const [[a], [b]] = [await raise("100K-001"), await raise("100K-002")];
    const { id } = await unit("SAR-CHARLIE-3");
    const results = await Promise.allSettled([dispatch(owner, a!.id, id), dispatch(owner, b!.id, id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "UNIT_BUSY" } });
    // Whatever ends the alert frees the unit: here the runner leaves the race, then is deleted.
    await withdrawRunner(owner, idOf.get("100K-001")!);
    await withdrawRunner(owner, idOf.get("100K-002")!);
    expect((await unit("SAR-CHARLIE-3")).status).toBe("AVAILABLE");
    const [c] = await raise("100K-003");
    await dispatch(owner, c!.id, id);
    await removeRunner(owner, DEMO_EVENT_ID, idOf.get("100K-003")!);
    expect((await unit("SAR-CHARLIE-3")).status).toBe("AVAILABLE");
  });
  test("nobody else can see or send anything, and a unit's status cannot be written by hand", async () => {
    const alert = await alertOf("100K-021");
    const { id } = await unit("SAR-BRAVO-2");
    for (const attempt of [() => intercepts(stranger, alert.id), () => dispatch(stranger, alert.id, id), () => loadLive(stranger, DEMO_EVENT_ID), () => loadTrack(stranger, DEMO_EVENT_ID, alert.runnerId), () => loadMedical(stranger, DEMO_EVENT_ID, alert.runnerId)]) expect(await failsWith(attempt())).toBe("NOT_FOUND");
    expect(await failsWith(recall(stranger, alert.id))).toBe("NOT_SENT");
    expect(await loadCourse(stranger, DEMO_EVENT_ID)).toBeNull();
    expect(await failsWith(asUser(owner, (tx) => tx.update(sarUnits).set({ status: "DISPATCHED" }).where(eq(sarUnits.id, id))))).toBe("42501");
  });
  test("live data has no medical details; the card has, for one runner of this race", async () => {
    const live = JSON.stringify(await loadLive(owner, DEMO_EVENT_ID));
    expect(live.length).toBeLessThan(12_000);
    expect(live).not.toMatch(/Aspirin|Karin Lindqvist|7700 900/);
    expect(await loadMedical(owner, DEMO_EVENT_ID, idOf.get("100K-021")!)).toMatchObject({ blood: "A-", allergies: "Aspirin", contact: "Karin Lindqvist" });
    expect(await failsWith(loadMedical(owner, randomUUID(), idOf.get("100K-021")!))).toBe("NOT_FOUND");
  });
  test("a track says which points were reconstructed", async () => {
    const { points, visits } = await loadTrack(owner, DEMO_EVENT_ID, idOf.get("100K-004")!);
    expect(points.filter(([, , guessed]) => guessed).length).toBeGreaterThan(20);
    expect(points.filter(([, , guessed]) => !guessed).length).toBeGreaterThan(20);
    expect(visits.length).toBeGreaterThan(0);
  });
});

describe("units of an own race", () => {
  test("are placed on the course, have distinct call signs, and stay once they were sent out", async () => {
    const { id: race, route } = await createRace(owner);
    await addUnit(owner, race, { callsign: "Medic 1", type: "MEDIC", distance: 5000 });
    await expect(addUnit(owner, race, { callsign: "medic 1", type: "MEDIC", distance: 1 })).rejects.toMatchObject({ code: "TAKEN" });
    await expect(addUnit(owner, race, { callsign: "Far", type: "MEDIC", distance: route.totalDistanceM + 1 })).rejects.toMatchObject({ code: "PAST_THE_END" });
    expect(await failsWith(addUnit(stranger, race, { callsign: "Spy", type: "MEDIC", distance: 1 }))).toBe("NOT_FOUND");
    const [medic] = await asServer((tx) => tx.select().from(sarUnits).where(eq(sarUnits.eventId, race)));
    await admin`insert into trailguard.runners (event_id, bib_number, full_name, gender, nationality) values (${race}, '1', 'A', 'F', 'IDN')`;
    const [alert] = await admin<{ id: string }[]>`insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom) select ${race}, id, 'SOS_EMERGENCY', 'CRITICAL', 'x', trailguard.point_at(${route.id}, 7000) from trailguard.runners where event_id = ${race} returning id`;
    await dispatch(owner, alert!.id, medic!.id);
    await resolveIncident(owner, alert!.id);
    await expect(removeUnit(owner, race, medic!.id)).rejects.toMatchObject({ code: "UNIT_USED" });
    expect((await asServer((tx) => tx.select().from(incidents).where(eq(incidents.id, alert!.id))))[0]).toMatchObject({ status: "RESOLVED", assignedSarId: medic!.id });
    await addUnit(owner, race, { callsign: "Spare", type: "SWEEPER", distance: 0 });
    const spare = (await asServer((tx) => tx.select().from(sarUnits).where(eq(sarUnits.eventId, race)))).find((u) => u.callsign === "Spare")!;
    await removeUnit(owner, race, spare.id);
  });
});
