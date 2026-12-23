import { describe, expect, test } from "vitest";
import { elevationAt, stretchAt, travelSeconds, type ProfilePoint } from "@/lib/geo/course";
import { distance3d, profileOf } from "@/lib/geo/distance";
import { gradeAdjustedPace, slopeFactor, toblerKmh } from "@/lib/geo/tobler";
import { projectCutoff } from "@/lib/race/cutoff";
import { flatSpeedFor, simulateRunner } from "@/lib/race/simulate";

const slope = (grade: number, km = 10): ProfilePoint[] =>
  Array.from({ length: km * 10 + 1 }, (_, i) => ({ dist_m: i * 100, ele_m: 1000 + i * 100 * grade, lat: 0, lng: 0, grade_pct: grade * 100 }));

describe("Tobler", () => {
  test("is fastest on a gentle descent and matches the published flat speed", () => {
    expect(toblerKmh(-0.05)).toBe(6);
    expect(toblerKmh(0)).toBeCloseTo(5.037, 3);
    expect(toblerKmh(0.3)).toBeLessThan(toblerKmh(0.2));
    expect(toblerKmh(-0.4)).toBeLessThan(toblerKmh(-0.1));
  });
  test("slope factor is 1 on the flat, and pace on a climb is worth a faster pace on the flat", () => {
    expect(slopeFactor(0)).toBe(1);
    expect(gradeAdjustedPace(6, 0)).toBe(10);
    expect(gradeAdjustedPace(3, 0.2)).toBeCloseTo(20 * Math.exp(-0.7), 6);
  });
});

describe("course maths", () => {
  test("haversine: one degree of latitude, and height adds by Pythagoras", () => {
    expect(distance3d([116, -8, 0], [116, -9, 0])).toBeCloseTo(111_195, 0);
    expect(distance3d([116, -8, 0], [116, -8, 25])).toBe(25);
    const flat = distance3d([116, -8, 0], [116.001, -8, 0]);
    expect(distance3d([116, -8, 0], [116.001, -8, 50])).toBeCloseTo(Math.hypot(flat, 50), 6);
  });
  test("finds the stretch and height at any distance, ends included", () => {
    const profile = slope(0.1, 1);
    expect([-5, 0, 99.9, 100, 950, 1000, 2000].map((d) => stretchAt(profile, d))).toEqual([0, 0, 0, 1, 9, 9, 9]);
    expect(elevationAt(profile, 250)).toBeCloseTo(1025);
    expect(elevationAt(profile, 5000)).toBeCloseTo(1100);
  });
  test("travel time on the flat is distance over speed, and climbing takes longer", () => {
    // Freshness starts at 100 %, so a short stretch is close to the plain answer.
    expect(travelSeconds(slope(0), 0, 100, 10)).toBeCloseTo(36, 6);
    expect(travelSeconds(slope(0.25), 0, 5000, 8)).toBeGreaterThan(2 * travelSeconds(slope(0), 0, 5000, 8));
    expect(travelSeconds(slope(0), 3000, 3000, 8)).toBe(0);
    const whole = travelSeconds(slope(0.1), 0, 7000, 8);
    const first = travelSeconds(slope(0.1), 0, 3050, 8);
    expect(first + travelSeconds(slope(0.1), 3050, 7000, 8, first)).toBeCloseTo(whole, 0);
  });
  test("a profile starts at 0, ends at the full distance and samples every 100 m", () => {
    const profile = profileOf([[116, -8, 0], [116.01, -8, 100], [116.01, -8, 100], [116.02, -8, 0]]);
    expect(profile[0]).toMatchObject({ dist_m: 0, ele_m: 0 });
    expect(profile[1]!.dist_m).toBe(100);
    expect(profile.at(-1)).toMatchObject({ ele_m: 0, lng: 116.02 });
    expect(profile[0]!.grade_pct).toBeCloseTo(9.07, 1);
  });
});

describe("race model", () => {
  const profile = slope(0, 20);
  const stops = [{ sequence: 1, distance: 5000, dwellSeconds: 600 }, { sequence: 2, distance: 12_000, dwellSeconds: 300 }];
  test("rests at each station, then goes on", () => {
    const race = simulateRunner({ profile, stops, flatKmh: 10, until: 100_000, fixEvery: 60 });
    expect(race.visits).toHaveLength(2);
    expect(race.visits[0]!.outAt! - race.visits[0]!.inAt).toBeCloseTo(600, 6);
    expect(race).toMatchObject({ distance: 20_000, resting: false });
    expect(race.finishedAt).toBeGreaterThan(2 * 3600);
  });
  test("fixes are evenly spaced, never go backwards and stop at the end", () => {
    const { fixes, distance } = simulateRunner({ profile, stops, flatKmh: 10, until: 4000, fixEvery: 60, fixesFrom: 600 });
    expect(fixes[0]!.at).toBe(600);
    fixes.slice(1).forEach((f, i) => {
      expect(f.at - fixes[i]!.at).toBe(60);
      expect(f.distance).toBeGreaterThanOrEqual(fixes[i]!.distance);
    });
    expect(fixes.at(-1)!.distance).toBeLessThanOrEqual(distance);
  });
  test("someone who retires stays at that station", () => {
    expect(simulateRunner({ profile, stops, flatKmh: 10, until: 100_000, fixEvery: 60, retiresAt: 1 })).toMatchObject({ distance: 5000, resting: true, finishedAt: null });
  });
  test("solves the speed that reaches a place in time", () => {
    const options = { profile, stops, until: 5000 };
    const flatKmh = flatSpeedFor(9000, options);
    expect(simulateRunner({ ...options, flatKmh, fixEvery: 60 }).distance).toBeCloseTo(9000, 0);
  });
  test("cut-off projections: comfortable, tight and too late", () => {
    const at = (cutoffSeconds: number) => projectCutoff({ profile, from: 0, to: 10_000, flatKmh: 10, elapsedSeconds: 0, cutoffSeconds }).status;
    expect([at(6000), at(4000), at(3000)]).toEqual(["ON_TRACK", "AT_RISK", "MISSED"]);
  });
});
