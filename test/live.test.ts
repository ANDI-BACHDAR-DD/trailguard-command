import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GET } from "@/app/api/live/[slug]/route";
import { asPublic, asServer } from "@/lib/db/client";
import { events } from "@/lib/db/schema";
import { seedExample } from "@/lib/demo/seed";
import { loadPublicLive, loadPublicRace } from "@/lib/race/public";
import { setPublic } from "@/lib/race/setup";
import { rank } from "@/lib/race/standings";
import { admin, createRace, failsWith, signUp } from "./support/fixtures";

let owner: string;
let race: { id: string; slug: string };
const get = (slug: string) => GET(new Request(`https://trailguard.test/api/live/${slug}`), { params: Promise.resolve({ slug }) });

beforeAll(async () => {
  owner = (await signUp("Director")).id;
  await seedExample({ ownerId: owner });
  race = (await asServer((tx) => tx.select().from(events).where(eq(events.organizerId, owner))))[0]!;
});
afterAll(async () => { await admin`delete from trailguard.events where organizer_id = ${owner}`; });

describe("the public page", () => {
  test("shows the course, the stations and everyone in order", async () => {
    const [found, live] = [await loadPublicRace(race.slug), await loadPublicLive(race.slug)];
    expect(found!.stations).toHaveLength(7);
    expect(found!.vertices.length).toBeGreaterThan(500);
    expect(live!.runners).toHaveLength(25);
    const places = live!.runners.filter((r) => r.place).map((r) => r.distance);
    expect(places).toEqual([...places].sort((a, b) => b - a));
    expect(live!.runners.at(-1)).toMatchObject({ status: "DNF", place: null });
    expect(live!.feed.length).toBeGreaterThan(5);
    expect(live!.feed.map((c) => c.at)).toEqual(live!.feed.map((c) => c.at).sort().reverse());
  });
  test("tells nothing medical, no contact, no position and no emergency", async () => {
    await admin`update trailguard.runners set status = 'SOS_EMERGENCY' where event_id = ${race.id} and bib_number = '100K-010'`;
    const text = await (await get(race.slug)).text();
    const secrets = await admin<{ allergies: string | null; contact: string; phone: string }[]>`select allergies, emergency_contact_name as contact, emergency_contact_phone as phone from trailguard.runners where event_id = ${race.id}`;
    for (const { allergies, contact, phone } of secrets) for (const secret of [allergies, contact, phone]) if (secret) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/SOS|STATIONARY|HYPOTHERMIA|OFF_COURSE|"lat"|"lng"|blood|battery|heart/i);
    expect((await loadPublicLive(race.slug))!.runners.find((r) => r.bib === "100K-010")!.status).toBe("RACING");
  });
  test("the role behind it has no right to any table, whatever the query", async () => {
    for (const table of ["runners", "events", "incidents", "telemetry_points", "checkpoint_logs", "sar_units", "profiles", "ingest_keys", "race_routes", "aid_stations", "signal_gaps"]) {
      expect(await failsWith(asPublic((tx) => tx.execute(sql`select 1 from ${sql.raw(`trailguard.${table}`)}`)))).toBe("42501");
    }
    expect(await failsWith(asPublic((tx) => tx.execute(sql`delete from trailguard.public_races`)))).toBe("42501");
  });
  test("every view can be read on a connection nobody used before", async () => {
    // PostGIS remembers a projection for as long as a connection lives. One that seeded the race hides a missing right.
    for (const view of ["races", "courses", "stations", "runners", "checkins"]) {
      const fresh = postgres(process.env.DATABASE_URL!, { max: 1 });
      try {
        const rows = await fresh.begin(async (tx) => { await tx`set local role trailguard_public`; return tx.unsafe(`select * from trailguard.public_${view}`); });
        expect(rows.length, view).toBeGreaterThan(0);
      } finally {
        await fresh.end();
      }
    }
  });
  test("the views hold no column that is not meant for everyone", async () => {
    const columns = await admin`select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'trailguard' and table_name = 'public_runners' order by ordinal_position`;
    expect(columns.map((r) => r.c.split(".")[1])).toEqual(["id", "event_id", "bib_number", "full_name", "gender", "nationality", "distance_along_route_m", "last_seen_at", "next_station_eta", "status"]);
  });
  test("a private race looks like one that does not exist, until its organizer opens it, and again after", async () => {
    const mine = await createRace(owner);
    const slug = `test-${mine.id}`;
    expect((await get(slug)).status).toBe(404);
    expect(await loadPublicRace(slug)).toBeNull();
    const stranger = await signUp("Stranger");
    await expect(setPublic(stranger.id, mine.id, true)).rejects.toMatchObject({ status: 404 });
    await setPublic(owner, mine.id, true);
    expect((await get(slug)).status).toBe(200);
    await setPublic(owner, mine.id, false);
    expect((await get(slug)).status).toBe(404);
    expect((await get("Robert'); drop table")).status).toBe(404);
  });
  test("answers are kept by the CDN for a few seconds, refusals are not", async () => {
    expect((await get(race.slug)).headers.get("cache-control")).toContain("s-maxage=5");
    expect((await get("nothing-here")).headers.get("cache-control")).toBe("no-store");
  });
});

describe("standings", () => {
  const r = (bib: string, gender: "M" | "F" | null, distance: number, extra: { status?: string; finishedAt?: string } = {}) => ({ bib, gender, distance, status: extra.status ?? "RACING", finishedAt: extra.finishedAt ?? null });
  test("finishers by time, then distance, then those who stopped, who have no place", () => {
    const order = rank([r("1", "M", 50), r("2", "F", 70), r("3", "M", 100, { status: "FINISHED", finishedAt: "2026-01-02T00:00:00.000Z" }), r("4", "F", 100, { status: "FINISHED", finishedAt: "2026-01-01T00:00:00.000Z" }), r("5", "M", 90, { status: "DNF" }), r("6", null, 60)]);
    expect(order.map((x) => [x.bib, x.place, x.genderPlace])).toEqual([["4", 1, 1], ["3", 2, 1], ["2", 3, 2], ["6", 4, null], ["1", 5, 2], ["5", null, null]]);
  });
});
