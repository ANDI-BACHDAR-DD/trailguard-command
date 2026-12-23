import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { asServer } from "@/lib/db/client";
import { events } from "@/lib/db/schema";
import { seedExample } from "@/lib/demo/seed";
import { advanceSimulation, startSimulation, stopSimulation } from "@/lib/demo/simulator";
import { SCENES, STORY } from "@/lib/demo/story";
import { loadLive, loadWeather } from "@/lib/race/command";
import { dispatch, intercepts } from "@/lib/race/rescue";
import { resolveIncident } from "@/lib/race/setup";
import { ingest } from "@/lib/telemetry/ingest";
import { readPackets } from "@/lib/telemetry/packet";
import { admin, createRace, signUp } from "./support/fixtures";

let userId: string;
let eventId: string;
const race = async () => (await asServer((tx) => tx.select().from(events).where(eq(events.id, eventId))))[0]!;
const minute = async () => { const e = await race(); return (e.simClock!.getTime() - e.simFrom!.getTime()) / 60_000; };
const live = () => loadLive(userId, eventId);
const runner = async (bib: string) => (await live()).runners.find((r) => r.bib === bib)!;
const alertsOf = async (bib: string) => { const now = await live(); const { id } = now.runners.find((r) => r.bib === bib)!; return now.alerts.filter((a) => a.runnerId === id); };
/** Pretends the last step was a minute ago, so that the next one is as long as steps get. */
const step = async () => { await admin`update trailguard.events set sim_ticked_at = now() - interval '1 minute' where id = ${eventId}`; return advanceSimulation(userId, eventId); };
const until = async (target: number) => { while ((await minute()) < target) await step(); };

beforeAll(async () => {
  userId = (await signUp("Simulator")).id;
  await seedExample({ ownerId: userId });
  eventId = (await asServer((tx) => tx.select().from(events).where(eq(events.organizerId, userId))))[0]!.id;
  await startSimulation(userId, eventId);
}, 60_000);
afterAll(async () => { await admin`delete from trailguard.events where organizer_id = ${userId}`; });

// One story told in order: each test carries on where the one before it stopped.
describe("the simulated race", () => {
  test("begins seven hours in with everyone in contact, nothing wrong, and no signal in the future", async () => {
    const now = await live();
    expect(now.simulation).toMatchObject({ running: true });
    expect((Date.parse(now.simulation!.clock) - Date.parse(now.start)) / 3_600_000).toBe(STORY.hours);
    expect(now.runners).toHaveLength(25);
    expect(now.runners.filter((r) => r.silent !== null || !["RACING", "AT_AID_STATION", "DNF"].includes(r.status))).toEqual([]);
    expect(Date.parse(now.simulation!.clock) + STORY.minutes * 60_000).toBeLessThan(Date.now());
  });
  test("moves on once however many screens ask, and not before it is time", async () => {
    await admin`update trailguard.events set sim_ticked_at = now() - interval '3 seconds' where id = ${eventId}`;
    const moved = await Promise.all([1, 2, 3].map(() => advanceSimulation(userId, eventId)));
    expect(moved.filter((m) => m.moved)).toHaveLength(1);
    // Three seconds are a minute of racing.
    expect(await minute()).toBeCloseTo(1, 0);
    expect(await advanceSimulation(userId, eventId)).toEqual({ moved: false });
  });
  test("pressing start while it runs joins it", async () => {
    const before = await minute();
    expect(await startSimulation(userId, eventId)).toEqual({ joined: true });
    expect(await minute()).toBe(before);
  });
  test("a real beacon cannot send into it", async () => {
    const { packets } = readPackets({ packets: [{ bib_number: "100K-001", lat: -8.3, lng: 116.4, recorded_at: new Date().toISOString() }] });
    await expect(ingest({ keyId: "x", eventId, runner: null }, packets)).rejects.toMatchObject({ code: "SIMULATED" });
  });
  test("014 strays about 85 m and 007 falls silent", async () => {
    await until(14);
    expect((await alertsOf("100K-014")).map((a) => a.type)).toEqual(["OFF_COURSE"]);
    // Measured to the trail with all its bends, so not exactly the 85 m of the story.
    const metres = parseInt((await alertsOf("100K-014"))[0]!.description);
    expect(metres).toBeGreaterThan(65);
    expect(metres).toBeLessThan(110);
    expect((await runner("100K-007")).silent).toBeGreaterThanOrEqual(7);
  });
  test("the unit that is sent walks there, on the clock of the simulation", async () => {
    const alert = (await alertsOf("100K-014"))[0]!;
    const { options } = await intercepts(userId, alert.id);
    expect(options).toHaveLength(2);
    const { eta } = await dispatch(userId, alert.id, options[0]!.unitId);
    const clock = (await race()).simClock!.getTime();
    expect((eta.getTime() - clock) / 1000).toBeCloseTo(options[0]!.seconds, -1);
    const before = await minute();
    await step(); await step();
    const after = (await intercepts(userId, alert.id)).options[0]!;
    // The alert stays where the runner is, so the way there may have grown by a few metres.
    expect(options[0]!.seconds - after.seconds).toBeGreaterThan(((await minute()) - before) * 60 * 0.7);
    expect((await live()).units.find((u) => u.id === options[0]!.unitId)!.status).toBe("DISPATCHED");
  });
  test("021 calls for help on the summit ridge", async () => {
    await until(STORY.sos.at + 0.1);
    const sos = (await alertsOf("100K-021")).find((a) => a.type === "SOS_EMERGENCY")!;
    expect(sos).toMatchObject({ severity: "CRITICAL", status: "OPEN" });
    expect((await runner("100K-021")).elevation).toBeGreaterThanOrEqual(3400);
  });
  test("closing an alert works on the simulated clock too", async () => {
    const before = (await alertsOf("100K-021")).find((a) => a.type === "PROJECTED_COT_MISS");
    if (before) await resolveIncident(userId, before.id);
    const [row] = await admin`select resolved_at from trailguard.incidents where id = ${before!.id}`;
    expect(row!.resolved_at.getTime()).toBe((await race()).simClock!.getTime());
  });
  test("007 comes back and her way through the valley is reconstructed", async () => {
    await until(STORY.lost.to + 2);
    const now = await live();
    const dewi = now.runners.find((r) => r.bib === "100K-007")!;
    expect(dewi.silent).toBeNull();
    const gaps = now.gaps.filter((g) => g.runnerId === dewi.id);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.to - gaps[0]!.from).toBeGreaterThan(2000);
    const [guessed] = await admin`select count(*)::int as n from trailguard.telemetry_points where runner_id = ${dewi.id} and is_interpolated`;
    expect(guessed!.n).toBeGreaterThan(10);
  });
  test("the ten-minute sweep leaves it alone, though every early cut-off is past in real time", async () => {
    await admin`update trailguard.aid_stations set cot_time = now() - interval '1 minute' where event_id = ${eventId} and sequence_order = 2`;
    const before = (await live()).alerts.length;
    await admin`select * from trailguard_private.sweep()`;
    expect((await live()).alerts).toHaveLength(before);
  });
  test("runs to its end with only the alerts of the story, then stands still", async () => {
    await until(STORY.minutes);
    const now = await live();
    expect(now.simulation!.running).toBe(false);
    expect(await step()).toEqual({ moved: false });
    const [others] = await admin`select count(*)::int as n from trailguard.incidents i join trailguard.runners r on r.id = i.runner_id
      where i.event_id = ${eventId} and i.type <> 'PROJECTED_COT_MISS' and i.created_at > (select sim_from from trailguard.events where id = ${eventId}) and r.bib_number not in ('100K-007', '100K-014', '100K-021')`;
    expect(others!.n).toBe(0);
    // Back on the trail, but a unit was sent, so a person has to close this one.
    expect((await alertsOf("100K-014")).filter((a) => a.type === "OFF_COURSE").map((a) => a.status)).toEqual(["DISPATCHED"]);
    const [track] = await admin`select offset_m from trailguard.telemetry_points where runner_id = ${(await runner("100K-014")).id} order by recorded_at desc limit 1`;
    expect(track!.offset_m).toBeLessThan(40);
  }, 60_000);
  test("the weather is the story's, not today's", async () => {
    const places = await loadWeather(userId, eventId);
    expect(Math.min(...places.map((p) => p.temperatureC))).toBe(4);
  });
  test("can be started again under the same address, and ended", async () => {
    const { slug, startTime } = await race();
    expect(await startSimulation(userId, eventId)).toEqual({ joined: false });
    expect(await minute()).toBe(0);
    await stopSimulation(userId, eventId);
    const now = await live();
    expect(now.simulation).toBeNull();
    expect((await race()).slug).toBe(slug);
    expect((await race()).startTime).not.toEqual(startTime);
  });
  test("is refused for a real race and for someone else's", async () => {
    const real = await createRace(userId);
    await expect(startSimulation(userId, real.id)).rejects.toMatchObject({ code: "NOT_AN_EXAMPLE" });
    const other = await signUp("Stranger");
    await expect(startSimulation(other.id, eventId)).rejects.toMatchObject({ status: 404 });
    await expect(advanceSimulation(other.id, eventId)).rejects.toMatchObject({ status: 404 });
  });
  test("every scene is about a runner of the race, in order", () => {
    expect([...SCENES].map((s) => s.minute)).toEqual([...SCENES].map((s) => s.minute).sort((a, b) => a - b));
    expect(SCENES.at(-1)!.minute).toBeLessThan(STORY.minutes);
  });
});
