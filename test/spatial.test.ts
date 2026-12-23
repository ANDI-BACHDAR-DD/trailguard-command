import { beforeAll, describe, expect, test } from "vitest";
import { asServer } from "@/lib/db/client";
import type { raceRoutes } from "@/lib/db/schema";
import { profileOf } from "@/lib/geo/distance";
import { locateOnRoute, stationAt } from "@/lib/geo/sql";
import { admin, createRace, failsWith, RINJANI, signUp } from "./support/fixtures";

type Route = typeof raceRoutes.$inferSelect;
let owner: string;
let eventId: string;
let route: Route;
const LAKE = { lat: -8.3919, lng: 116.41938 };

beforeAll(async () => {
  owner = (await signUp()).id;
  ({ id: eventId, route } = await createRace(owner));
});
const locate = (at: { lat: number; lng: number }, window?: { from: number; to: number }) => asServer((tx) => locateOnRoute(tx, route.id, at, window));
/** The spot `metres` away from the course at a distance along it, at a right angle to the trail. */
const beside = async (distance: number, metres: number) => (await admin<{ lat: number; lng: number }[]>`
  select extensions.st_y(g::extensions.geometry) as lat, extensions.st_x(g::extensions.geometry) as lng from (
    select extensions.st_project(extensions.geography(a), ${metres}::float8, extensions.st_azimuth(extensions.geography(a), extensions.geography(b)) + pi() / 2) as g
    from trailguard.point_at(${route.id}, ${distance}) a, trailguard.point_at(${route.id}, ${distance + 5}) b) q`)[0]!;

describe("compiling a course", () => {
  test("Rinjani is a 100 km course with 6,100 m of climbing that ends where it starts", () => {
    expect(route.totalDistanceM).toBeCloseTo(100_055, -1);
    expect(route.elevationGainM).toBe(6115);
    expect(Math.abs(route.elevationGainM - route.elevationLossM)).toBeLessThan(10);
    expect(Math.max(...route.elevationProfile.map((p) => p.ele_m))).toBeGreaterThan(3630);
  });
  test("the profile has a sample every 100 m and agrees with the haversine version", () => {
    const local = profileOf(RINJANI);
    expect(route.elevationProfile.map((p) => p.dist_m).slice(0, 3)).toEqual([0, 100, 200]);
    expect(route.elevationProfile.at(-1)!.dist_m).toBeCloseTo(route.totalDistanceM, 0);
    expect(Math.abs(local.at(-1)!.dist_m / route.totalDistanceM - 1)).toBeLessThan(0.005);
    const i = route.elevationProfile.findIndex((p) => p.ele_m > 2000);
    expect(route.elevationProfile[i - 1]!.grade_pct).toBeGreaterThan(0);
  });
  test("a known shape: 1 km east and 100 m up, then the same way down", async () => {
    const lng = 116 + 1000 / 110_240; // metres per degree of longitude at 8 south, on the ellipsoid
    const { route: hill } = await createRace(owner, [[116, -8, 0], [lng, -8, 100], [116, -8, 0]]);
    expect(hill.totalDistanceM).toBeCloseTo(2 * Math.hypot(1000, 100), -1);
    expect(hill).toMatchObject({ elevationGainM: 100, elevationLossM: 100 });
    expect(hill.elevationProfile[0]!.grade_pct).toBeCloseTo(10, 0);
  });
  test("height wiggles under 5 m are noise, not climbing", async () => {
    const { route: flat } = await createRace(owner, Array.from({ length: 200 }, (_, i) => [116 + i / 10_000, -8, 100 + (i % 2) * 3] as const));
    expect(flat).toMatchObject({ elevationGainM: 0, elevationLossM: 0 });
  });
  test("a changed course is measured again, and the derived columns cannot be set by hand", async () => {
    const { id } = await createRace(owner, [[116, -8, 0], [116.01, -8, 0]]);
    await admin`update trailguard.race_routes set total_distance_m = 5, route_geom = extensions.st_geomfromtext('LINESTRING Z(116 -8 0, 116.02 -8 0)', 4326) where event_id = ${id}`;
    const [row] = await admin<{ d: number }[]>`select total_distance_m as d from trailguard.race_routes where event_id = ${id}`;
    expect(row!.d).toBeCloseTo(2205, -1);
  });
  test("refuses a course without length", async () => {
    expect(await failsWith(createRace(owner, [[116, -8, 0], [116, -8, 0]]))).toBe("22023");
  });
  test("works north of the equator and picks the right zone", async () => {
    const { route: alps } = await createRace(owner, [[6.86, 45.92, 1035], [6.88, 45.93, 1500]]);
    const [row] = await admin<{ srid: number }[]>`select extensions.st_srid(measured_geom) as srid from trailguard.race_routes where id = ${alps.id}`;
    expect(row!.srid).toBe(32632);
  });
});

describe("locating a runner", () => {
  test("reads the distance back within a metre, all along the course", async () => {
    for (let m = 250; m < route.totalDistanceM; m += 4973) {
      const found = await locate(await beside(m, 0), { from: m - 1000, to: m + 1000 });
      expect(found!.distanceM).toBeGreaterThan(m - 1);
      expect(found!.distanceM).toBeLessThan(m + 1);
      expect(found!.isOffCourse).toBe(false);
    }
  });
  test("the lake camp is km 26 on the way out and km 82 on the way back", async () => {
    expect((await locate(LAKE, { from: 20_000, to: 35_000 }))!.distanceM).toBeCloseTo(26_057, -1);
    expect((await locate(LAKE, { from: 75_000, to: 90_000 }))!.distanceM).toBeCloseTo(82_098, -1);
  });
  test("the corridor is 50 m: 40 m aside is on course, 85 m aside is not", async () => {
    // The long traverse above Sembalun, where the trail does not double back on itself.
    const near = await locate(await beside(7000, 40));
    const far = await locate(await beside(7000, 85));
    expect(near).toMatchObject({ isOffCourse: false });
    expect(far).toMatchObject({ isOffCourse: true });
    expect(near!.offsetM).toBeLessThanOrEqual(40.1);
    expect(far!.offsetM).toBeGreaterThan(50);
  });
  test("a window past the finish or an unknown course gives no answer instead of a wrong one", async () => {
    expect(await locate(LAKE, { from: 150_000, to: 160_000 })).toBeNull();
    expect(await asServer((tx) => locateOnRoute(tx, "00000000-0000-0000-0000-000000000000", LAKE))).toBeNull();
  });
});

describe("cutting the course", () => {
  const slice = async (from: number, to: number) => (await admin<{ length: number | null; first: string; last: string; points: number }[]>`
    select extensions.st_3dlength(extensions.st_transform(g, 32750)) as length, extensions.st_npoints(g) as points,
      extensions.st_astext(extensions.st_startpoint(g), 5) as first, extensions.st_astext(extensions.st_endpoint(g), 5) as last
    from trailguard.route_slice(${route.id}, ${from}, ${to}) g`)[0]!;
  test("follows the trail between two distances, bends included", async () => {
    const part = await slice(30_000, 34_200);
    expect(part.length! / 4200).toBeCloseTo(1, 2);
    expect(part.points).toBeGreaterThan(50);
  });
  test("backwards gives the same line reversed", async () => {
    const [there, back] = [await slice(30_000, 34_200), await slice(34_200, 30_000)];
    expect([back.first, back.last]).toEqual([there.last, there.first]);
  });
  test("keeps to the course's ends", async () => {
    expect((await slice(-500, 1000)).length! / 1000).toBeCloseTo(1, 2);
    expect((await slice(99_055, 200_000)).length! / 1000).toBeCloseTo(1, 2);
  });
});

describe("aid station geofences", () => {
  beforeAll(async () => {
    for (const [i, distance] of [26_057, 82_098].entries()) {
      await admin`insert into trailguard.aid_stations (event_id, name, sequence_order, distance_from_start_m, elevation_m, cot_time, location_geom)
        values (${eventId}, ${`Lake ${i + 1}`}, ${i + 1}, ${distance}, 2010, now(), trailguard.point_at(${route.id}, ${distance}))`;
    }
  });
  const at = (position: { lat: number; lng: number }, near?: number) => asServer((tx) => stationAt(tx, eventId, position, near));
  test("knows which visit it is from the runner's distance", async () => {
    expect((await at(LAKE, 25_900))!.name).toBe("Lake 1");
    expect((await at(LAKE, 82_000))!.name).toBe("Lake 2");
  });
  test("ends 100 m from the station", async () => {
    const north = async (metres: number) => (await admin<{ lat: number; lng: number }[]>`
      select extensions.st_y(g::extensions.geometry) as lat, extensions.st_x(g::extensions.geometry) as lng
      from extensions.st_project(extensions.geography(trailguard.point_at(${route.id}, 26057)), ${metres}::float8, 0::float8) g`)[0]!;
    expect(await at(await north(99))).not.toBeNull();
    expect(await at(await north(101))).toBeNull();
  });
});

describe("rounding", () => {
  test("a runner at the one place where PostGIS puts the end of a piece at 1.0000000000000002 can still send a signal", async () => {
    // Found on the live site: every signal after this distance failed, and with it the simulated race.
    const last = 26_994.9683464153;
    const { route } = await createRace((await signUp()).id);
    const [at] = await admin`select extensions.st_y(p) as lat, extensions.st_x(p) as lng from trailguard.point_at(${route.id}, ${last + 45}) p`;
    const points = [{ at: "2026-12-23T11:28:26Z", lat: at!.lat, lng: at!.lng }];
    const [hit] = await admin`select distance_m from trailguard.match_track(${route.id}, ${JSON.stringify(points)}::text::jsonb, ${last}, '2026-12-23T11:26:36Z')`;
    expect(hit!.distance_m).toBeCloseTo(last + 45, 0);
    const [piece] = await admin`select distance_m from trailguard.locate_on_route(${route.id}, ${at!.lng}, ${at!.lat}, ${last - 100}, ${last})`;
    expect(piece!.distance_m).toBeCloseTo(last, 3);
  });
});
