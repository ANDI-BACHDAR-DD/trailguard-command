import { describe, expect, test } from "vitest";
import { travelSeconds, type Profile } from "@/lib/geo/course";
import { arrivals, likelyPlace, reachAfter, timeMarks, usualStop } from "@/lib/race/forecast";

/** Ten flat kilometres, then five at 20 % up. */
const profile: Profile = Array.from({ length: 151 }, (_, i) => ({ dist_m: i * 100, ele_m: Math.max(0, i - 100) * 20, lat: 0, lng: i / 1000, grade_pct: i < 100 ? 0 : 20 }));
const walker = { distance: 2000, flatKmh: 6, at: 3600 };
const cutoff = "2026-12-23T00:00:00Z";
const stations = [{ id: "a", kind: "AID_STATION", name: "A", distance: 5000, cutoff }, { id: "b", kind: "AID_STATION", name: "B", distance: 9000, cutoff }, { id: "f", kind: "FINISH", name: "F", distance: 15_000, cutoff }];

describe("where a runner will be", () => {
  test("reaching a distance is the reverse of the time it takes", () => {
    for (const to of [2450, 9000, 12_300]) {
      const seconds = travelSeconds(profile, walker.distance, to, walker.flatKmh, walker.at);
      expect(Math.abs(reachAfter(profile, walker, seconds) - to)).toBeLessThan(5);
    }
  });
  test("nobody runs past the finish", () => expect(reachAfter(profile, walker, 1e6)).toBe(15_000));
  test("arrivals count the stops on the way, but not one before the next station", () => {
    const [a, b, f] = arrivals(profile, stations, walker, 600);
    expect(a!.at).toBeCloseTo(3600 + travelSeconds(profile, 2000, 5000, 6, 3600), 3);
    expect(b!.at - a!.at).toBeCloseTo(600 + travelSeconds(profile, 5000, 9000, 6, a!.at + 600), 3);
    expect(f!.at).toBeGreaterThan(b!.at + 600);
  });
  test("only stations ahead are listed", () => expect(arrivals(profile, stations, { ...walker, distance: 9000 }, 600).map((x) => x.station.id)).toEqual(["f"]));
  test("marks stand at round clock times, few enough to read, and before the station", () => {
    const start = Date.UTC(2026, 11, 23, 0, 7);
    const marks = timeMarks(profile, walker, 9000, start);
    expect(marks.length).toBeGreaterThan(1);
    expect(marks.length).toBeLessThanOrEqual(6);
    for (const { at, m } of marks) {
      expect((start / 1000 + at) % 300).toBeCloseTo(0, 6);
      expect(m).toBeGreaterThan(2000);
      expect(m).toBeLessThan(9000);
    }
  });
  test("the likely place grows with the silence and holds the usual pace in the middle", () => {
    const [short, long] = [likelyPlace(profile, walker, 600), likelyPlace(profile, walker, 1800)];
    expect(short.from).toBeLessThan(short.likely);
    expect(short.likely).toBeLessThan(short.to);
    expect(long.to - long.from).toBeGreaterThan(2 * (short.to - short.from));
  });
  test("a stop is as long as this runner's usually are", () => {
    expect(usualStop([])).toBe(600);
    expect(usualStop([null, 0, 300, 900, 480])).toBe(480);
  });
});
