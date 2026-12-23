import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import { asServer } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import { DEMO_EVENT_ID, RUNNERS } from "@/lib/demo/data";
import { previewRace } from "@/lib/demo/preview";
import { seedDemo, seedExample } from "@/lib/demo/seed";
import { loadOverview, type Overview } from "@/lib/race/overview";
import { silentMinutes } from "@/lib/race/silence";
import { admin, signUp } from "./support/fixtures";

let owner: string;
let race: Overview;
const now = new Date("2026-12-23T06:10:00Z");

beforeAll(async () => {
  owner = (await signUp()).id;
  await seedDemo({ ownerId: owner, now });
  race = (await loadOverview(owner))!;
});
const byBib = (n: number) => race.runners.find((r) => r.bib === `100K-${String(n).padStart(3, "0")}`)!;

describe("the Rinjani demo race", () => {
  test("has what the brief asks for: 25 runners, 6 aid stations and a finish, 3 rescue units", () => {
    expect(race.runners).toHaveLength(25);
    expect(race.stations.filter((s) => s.kind === "AID_STATION")).toHaveLength(6);
    expect(race.stations.at(-1)).toMatchObject({ kind: "FINISH", sequence: 7 });
    expect(race.units.map((u) => u.type).sort()).toEqual(["EVAC_TEAM", "MEDIC", "SWEEPER"]);
    expect(race.event).toMatchObject({ id: DEMO_EVENT_ID, status: "LIVE" });
  });
  test("started on the half hour, seven hours ago", () => {
    expect(race.event.startTime.toISOString()).toBe("2026-12-22T23:00:00.000Z");
  });
  test("stations lie on the course in order, and later ones close later", () => {
    race.stations.slice(1).forEach((s, i) => {
      expect(s.distance).toBeGreaterThan(race.stations[i]!.distance);
      expect(s.cutoff.getTime()).toBeGreaterThan(race.stations[i]!.cutoff.getTime());
    });
    expect(race.stations.map((s) => s.elevation)).toEqual([2625, 2013, 386, 641, 386, 2013, 1156].map((m) => expect.closeTo(m, -1)));
  });
  test("puts the three runners the simulator needs where it needs them", () => {
    expect(byBib(7).distance).toBeCloseTo(31_000, -1);
    expect(byBib(14).distance).toBeCloseTo(23_600, -1);
    expect(byBib(21).elevation).toBeGreaterThanOrEqual(3380);
    expect(byBib(21).elevation).toBeLessThanOrEqual(3420);
  });
  test("one runner has not moved for 19 minutes, and there is an alert that says so", () => {
    expect(byBib(8)).toMatchObject({ status: "STATIONARY_DANGER", distance: expect.closeTo(28_400, -1) });
    expect(race.alerts.filter((a) => a.type === "STATIONARY_DANGER")).toMatchObject([{ bib: "100K-008", status: "OPEN" }]);
  });
  test("check-ins agree with distances: a runner has visited exactly the stations behind them", async () => {
    const rows = await admin<{ wrong: number }[]>`
      select count(*)::int as wrong from trailguard.runners r join trailguard.aid_stations s using (event_id)
      left join trailguard.checkpoint_logs l on l.runner_id = r.id and l.aid_station_id = s.id
      where r.event_id = ${DEMO_EVENT_ID} and (r.distance_along_route_m >= s.distance_from_start_m) <> (l.id is not null)`;
    expect(rows[0]!.wrong).toBe(0);
  });
  test("nobody passed a station after it closed", async () => {
    const [row] = await admin<{ n: number }[]>`select count(*)::int as n from trailguard.checkpoint_logs l join trailguard.aid_stations s on s.id = l.aid_station_id where l.event_id = ${DEMO_EVENT_ID} and l.in_time > s.cot_time`;
    expect(row!.n).toBe(0);
  });
  test("GPS tracks wander at most 8 m, stay in the last two hours and never lie in the future", async () => {
    const [t] = await admin<{ n: number; far: number; first: Date; last: Date }[]>`
      select count(*)::int as n, max(extensions.st_distance(extensions.geography(t.point_geom), extensions.geography(r.route_geom))) as far, min(recorded_at) as first, max(recorded_at) as last
      from trailguard.telemetry_points t join trailguard.race_routes r using (event_id) where t.event_id = ${DEMO_EVENT_ID}`;
    expect(t!.n).toBeGreaterThan(1300);
    expect(t!.far).toBeLessThan(9);
    expect(t!.first.getTime()).toBeGreaterThanOrEqual(now.getTime() - 2 * 3_600_000);
    expect(t!.last.getTime()).toBeLessThanOrEqual(now.getTime());
  });
  test("everyone's last signal is also their last stored point, so the next one is measured from it", async () => {
    const rows = await admin<{ bib: string; same: boolean }[]>`select r.bib_number as bib, r.last_seen_at = max(t.recorded_at) and abs(r.distance_along_route_m - (array_agg(t.distance_m order by t.recorded_at desc))[1]) < 1 as same
      from trailguard.runners r join trailguard.telemetry_points t on t.runner_id = r.id where r.event_id = ${DEMO_EVENT_ID} group by r.id`;
    expect(rows).toHaveLength(25);
    expect(rows.filter((r) => !r.same)).toEqual([]);
  });
  test("one runner is in a dead zone, and two have been brought back from one", () => {
    expect([...silentMinutes(race.runners)].map(([id]) => race.runners.find((r) => r.id === id)!.bib)).toEqual(["100K-007"]);
    expect(race.gaps.map((g) => g.bib).sort()).toEqual(["100K-004", "100K-009"]);
  });
  test("every projected miss has one open alert, and the runner who withdrew has a closed one", () => {
    const missed = race.runners.filter((r) => r.cutoff === "MISSED").map((r) => r.bib).sort();
    expect(missed.length).toBeGreaterThan(0);
    expect(race.alerts.filter((a) => a.type === "PROJECTED_COT_MISS" && a.status === "OPEN").map((a) => a.bib).sort()).toEqual(missed);
    expect(byBib(25).status).toBe("DNF");
    expect(race.alerts.find((a) => a.bib === "100K-025")).toMatchObject({ status: "RESOLVED", unit: "SAR-ALPHA-1" });
  });
  test("the overview never carries medical details", () => {
    const sent = JSON.stringify(race);
    for (const r of RUNNERS) expect(sent).not.toContain(r.contact);
    expect(sent).not.toContain("Penicillin");
  });
});

describe("rebuilding", () => {
  const seededAt = async () => (await asServer((tx) => tx.select({ at: profiles.demoSeededAt }).from(profiles).where(eq(profiles.id, owner))))[0]!.at;
  test("only when it is old enough, and once for visitors who arrive together", async () => {
    expect(await seedDemo({ ownerId: owner, olderThanMinutes: 30, now: new Date(now.getTime() + 29 * 60_000) })).toBe(false);
    const later = new Date(now.getTime() + 31 * 60_000);
    const built = await Promise.all([1, 2, 3].map(() => seedDemo({ ownerId: owner, olderThanMinutes: 30, now: later })));
    expect(built.filter(Boolean)).toHaveLength(1);
    expect(await seededAt()).toEqual(later);
    expect((await loadOverview(owner))!.runners).toHaveLength(25);
  });
  test("works at any hour of the day", async () => {
    for (let h = 0; h < 6; h++) await seedDemo({ ownerId: owner, now: new Date(now.getTime() + h * 4.3 * 3_600_000) });
  }, 60_000);
  test("an example in a personal account leaves the shared demo alone and can be started over", async () => {
    const visitor = (await signUp()).id;
    await seedExample({ ownerId: visitor });
    await seedExample({ ownerId: visitor });
    const [row] = await admin<{ mine: number; demo: number }[]>`select count(*) filter (where organizer_id = ${visitor})::int as mine, count(*) filter (where id = ${DEMO_EVENT_ID})::int as demo from trailguard.events`;
    expect(row).toEqual({ mine: 1, demo: 1 });
  });
  test("someone without a race gets null, not an error", async () => {
    expect(await loadOverview((await signUp()).id)).toBeNull();
    expect(await asServer((tx) => tx.execute(sql`select 1 as ok`))).toHaveLength(1);
  });
});

test("the front page draws the same race without a database", () => {
  const preview = previewRace(7.25);
  expect(preview.profile.at(-1)!.dist_m).toBeCloseTo(race.route.totalDistanceM, -3);
  expect(preview.runners).toHaveLength(25);
  expect(previewRace(7.25)).toEqual(preview);
});
