import { describe, expect, test } from "vitest";
import { courseAt, recorded, ring, slice, STEEPNESS, steepnessLines } from "@/components/command/map-style";
import { markOf } from "@/components/command/marks";
import { distance3d, profileOf } from "@/lib/geo/distance";
import type { Vertex } from "@/lib/geo/network";
import { RINJANI } from "./support/fixtures";

const profile = profileOf(RINJANI);
let m = 0;
const vertices: Vertex[] = RINJANI.map((p, i) => { if (i) m += distance3d(RINJANI[i - 1]!, p); return [...p, m] as const; });
type Coordinates = [number, number][];

describe("what the map draws", () => {
  test("the coloured course is one unbroken line in every steepness", () => {
    const { features } = steepnessLines(vertices, profile);
    const lines = features.map((f) => (f.geometry as unknown as { coordinates: Coordinates }).coordinates);
    lines.slice(1).forEach((l, i) => expect(l[0]).toEqual(lines[i]!.at(-1)));
    expect(lines.reduce((n, l) => n + l.length - 1, 0)).toBe(vertices.length - 1);
    expect(new Set(features.map((f) => f.properties!.steep)).size).toBe(STEEPNESS.length);
  });
  test("a reconstructed stretch starts and ends exactly where the gap does", () => {
    const { coordinates } = slice(vertices, 31_000, 34_500).geometry as unknown as { coordinates: Coordinates };
    const [start, end] = [courseAt(vertices, 31_000), courseAt(vertices, 34_500)];
    expect(coordinates[0]).toEqual([start.lng, start.lat]);
    expect(coordinates.at(-1)).toEqual([end.lng, end.lat]);
    expect(coordinates.length).toBeGreaterThan(20);
    expect(courseAt(vertices, 1e9)).toMatchObject({ lng: vertices.at(-1)![0], lat: vertices.at(-1)![1] });
  });
  test("a recorded track is not drawn across a gap", () => {
    const { features } = recorded([[1, 1, false], [2, 1, false], [3, 1, true], [4, 1, true], [5, 1, false], [6, 1, false], [7, 1, true], [8, 1, false]]);
    expect(features.map((f) => (f.geometry as unknown as { coordinates: Coordinates }).coordinates)).toEqual([[[1, 1], [2, 1]], [[5, 1], [6, 1]]]);
  });
  test("a geofence is as wide on the ground as it says", () => {
    const [circle] = ring({ lng: 116.42, lat: -8.39 }, 100).geometry.coordinates as [Coordinates];
    for (const [lng, lat] of circle) expect(distance3d([116.42, -8.39, 0], [lng, lat, 0])).toBeCloseTo(100, -0.5);
    expect(circle[0]![0]).toBeCloseTo(circle.at(-1)![0], 9);
  });
  test("an emergency outranks being out of contact, and that outranks being late", () => {
    const base = { status: "RACING", cutoff: "MISSED", silent: null } as const;
    expect(markOf(base)).toBe("warn");
    expect(markOf({ ...base, silent: 20 })).toBe("lost");
    expect(markOf({ ...base, silent: 20, status: "SOS_EMERGENCY" })).toBe("critical");
    expect(markOf({ ...base, status: "DNF" })).toBe("stopped");
  });
});
