import { describe, expect, test } from "vitest";
import { travelSeconds, type ProfilePoint } from "@/lib/geo/course";
import { climbBetween, flatMetres, readTrack, stretches } from "@/lib/geo/effort";
import { slopeFactor } from "@/lib/geo/tobler";
import { assessRisk, hypothermiaScore, windChill } from "@/lib/risk/hypothermia";
import { reconstructGap } from "@/lib/telemetry/atgi";
import { advance, nextStation, type Fix, type StationInfo } from "@/lib/telemetry/journey";
import { readPackets } from "@/lib/telemetry/packet";

/** 5 km flat, 2 km up at 25 %, 3 km flat. */
const profile: ProfilePoint[] = Array.from({ length: 101 }, (_, i) => {
  const m = i * 100;
  const rise = 0.25 / Math.sqrt(1 + 0.25 ** 2);
  return { dist_m: m, ele_m: 1000 + Math.min(2000, Math.max(0, m - 5000)) * rise, lat: -8 - m / 111_195, lng: 116, grade_pct: m >= 5000 && m < 7000 ? 25 : 0 };
});
const MIN = 60_000;

describe("effort", () => {
  test("a climb is worth more flat metres, and the way back down is counted as a descent", () => {
    expect(flatMetres(profile, 0, 5000)).toBeCloseTo(5000);
    expect(flatMetres(profile, 5000, 7000)).toBeCloseTo(2000 / slopeFactor(0.25));
    expect(flatMetres(profile, 7000, 5000)).toBeCloseTo(2000 / slopeFactor(-0.25));
    expect(flatMetres(profile, 4950, 5050)).toBeCloseTo(50 + 50 / slopeFactor(0.25));
    expect(flatMetres(profile, 3000, 3000)).toBe(0);
  });
  test("stretches cover exactly what was asked, both ways", () => {
    for (const [a, b] of [[130, 870], [870, 130], [0, 10_000], [10_000, 0], [500, 700], [700, 500]] as const) {
      const parts = [...stretches(profile, a, b)];
      expect(parts[0]!.from).toBe(a);
      expect(parts.at(-1)!.to).toBe(b);
      expect(parts.reduce((sum, p) => sum + Math.abs(p.to - p.from), 0)).toBeCloseTo(Math.abs(b - a));
    }
  });
  test("climb between two distances", () => {
    expect(climbBetween(profile, 0, 10_000)).toBeCloseTo(485, 0);
    expect(climbBetween(profile, 10_000, 0)).toBe(0);
  });
  test("reads the flat speed and a drop in pace from a track", () => {
    const now = 100 * MIN;
    // 6 km/h for 80 minutes, then a third of that.
    const track = Array.from({ length: 51 }, (_, i) => ({ at: i * 2 * MIN, distance: Math.min(i, 40) * 50 + Math.max(0, i - 40) * 17 }));
    const { flatKmh, drop } = readTrack(profile, track, now);
    expect(flatKmh).toBeGreaterThan(1.2);
    expect(drop).toBeCloseTo(0.66, 2);
    // The same slow minutes spent leaving an aid station say nothing yet.
    expect(readTrack(profile, track, now, now - 5 * MIN).drop).toBeNull();
    expect(readTrack(profile, [], now)).toEqual({ flatKmh: null, drop: null });
  });
});

describe("ATGI", () => {
  const gap = (from: number, to: number, minutes: number, usual: number | null = null) => reconstructGap(profile, { at: 0, distance: from }, { at: minutes * MIN, distance: to }, usual);
  test("only silence over 180 seconds with real progress is reconstructed", () => {
    expect(gap(1000, 1500, 3)).toBeNull();
    expect(gap(1000, 1500, 3.1)).not.toBeNull();
    expect(gap(1000, 1050, 30)).toBeNull();
    expect(gap(1500, 1000, 30)).toBeNull();
  });
  test("points run forward between both ends, one a minute, and never touch them", () => {
    const { points } = gap(4000, 8000, 60)!;
    expect(points).toHaveLength(59);
    points.forEach((p, i) => {
      expect(p.at).toBe((i + 1) * MIN);
      expect(p.distance).toBeGreaterThan(points[i - 1]?.distance ?? 4000);
      expect(p.distance).toBeLessThan(8000);
    });
  });
  test("time is shared by effort: the climb takes 1 / slope factor as long per metre as the flat", () => {
    const { points } = gap(3000, 9000, 120)!;
    const minutesIn = (from: number, to: number) => points.filter((p) => p.distance >= from && p.distance < to).length;
    expect(minutesIn(5000, 7000) / minutesIn(3000, 5000)).toBeCloseTo(1 / slopeFactor(0.25), 0);
    const total = travelSeconds(profile, 3000, 9000, 1);
    const halfway = points[59]!;
    // Freshness is part of travelSeconds and not of a gap, hence the loose match.
    expect(travelSeconds(profile, 3000, halfway.distance, 1) / total).toBeCloseTo(0.5, 1);
  });
  test("a very long gap is thinned to at most 120 points", () => {
    expect(gap(0, 10_000, 600)!.points.length).toBeLessThanOrEqual(120);
  });
  test("confidence is high at the usual pace, halves at twice it, and fades with time", () => {
    const flat = 6; // 1 km in 10 minutes
    expect(gap(0, 1000, 10, flat)!.confidence).toBeCloseTo(0.96, 2);
    expect(gap(0, 2000, 10, flat)!.confidence).toBeCloseTo(0.48, 2);
    expect(gap(0, 1000, 20, flat)!.confidence).toBeCloseTo(0.46, 2);
    expect(gap(0, 4800, 240, 1.2)!.confidence).toBeCloseTo(Math.exp(-1), 1);
  });
});

describe("hypothermia", () => {
  const cold = { temperatureC: 3, windKmh: 30, precipitationMmH: 2 };
  const base = { atStation: false, stayMinutes: 0, elevationM: 2800, paceDrop: null, weather: cold };
  test("wind chill matches the published table", () => {
    expect(windChill({ temperatureC: 0, windKmh: 30 })).toBeCloseTo(-6.5, 1);
    expect(windChill({ temperatureC: -10, windKmh: 20 })).toBeCloseTo(-17.9, 1);
    expect(windChill({ temperatureC: 15, windKmh: 50 })).toBe(15);
    expect(windChill({ temperatureC: 5, windKmh: 3 })).toBe(5);
  });
  test("a runner on the move is fine, and so is one resting at an aid station", () => {
    expect(assessRisk(base)).toBeNull();
    expect(assessRisk({ ...base, stayMinutes: 90, atStation: true })).toBeNull();
    expect(assessRisk({ ...base, stayMinutes: 15 })).toBeNull();
  });
  test("stopped for over 15 minutes: danger anywhere, a cold risk above 2,500 m under 6 °C", () => {
    expect(assessRisk({ ...base, stayMinutes: 16, elevationM: 400, weather: { ...cold, temperatureC: 27 } })?.type).toBe("STATIONARY_DANGER");
    expect(assessRisk({ ...base, stayMinutes: 16, weather: null })?.type).toBe("STATIONARY_DANGER");
    expect(assessRisk({ ...base, stayMinutes: 16 })?.type).toBe("HYPOTHERMIA_RISK");
    expect(assessRisk({ ...base, stayMinutes: 16, elevationM: 2500 })?.type).toBe("STATIONARY_DANGER");
    expect(assessRisk({ ...base, stayMinutes: 16, weather: { ...cold, temperatureC: 6 } })?.type).toBe("STATIONARY_DANGER");
  });
  test("slowing down by more than 45 % counts only in the cold and high up", () => {
    expect(assessRisk({ ...base, paceDrop: 0.45 })).toBeNull();
    expect(assessRisk({ ...base, paceDrop: 0.5 })).toMatchObject({ type: "HYPOTHERMIA_RISK", description: expect.stringContaining("Pace down 50% at 2,800 m") });
    expect(assessRisk({ ...base, paceDrop: 0.5, elevationM: 1200 })).toBeNull();
    expect(assessRisk({ ...base, paceDrop: 0.5, weather: null })).toBeNull();
  });
  test("the score rises with every factor and stays between 0 and 100", () => {
    const score = (c: Partial<typeof base> & { weather?: typeof cold }) => hypothermiaScore({ ...base, ...c });
    expect(score({ stayMinutes: 20 })).toBeGreaterThan(score({}));
    expect(score({ weather: { ...cold, windKmh: 60 } })).toBeGreaterThan(score({}));
    expect(score({ weather: { ...cold, precipitationMmH: 0 } })).toBeLessThan(score({}));
    expect(score({ stayMinutes: 600, weather: { temperatureC: -20, windKmh: 100, precipitationMmH: 50 } })).toBeLessThanOrEqual(100);
    expect(hypothermiaScore({ ...base, stayMinutes: 0, weather: { temperatureC: 28, windKmh: 5, precipitationMmH: 0 } })).toBe(0);
  });
});

describe("the journey", () => {
  const stations: StationInfo[] = [2000, 6000, 10_000].map((distance, i) => ({ id: `s${i + 1}`, kind: i === 2 ? "FINISH" : "AID_STATION", name: `S${i + 1}`, sequence: i + 1, distance, cutoff: 0 }));
  const fix = (minute: number, distance: number, stationId: string | null = null, east = 0): Fix => ({ at: minute * MIN, lat: -8 - distance / 111_195, lng: 116 + east / 110_000, distance, offset: 0, offCourse: false, elevation: 1000, stationId });
  const start = { at: 0, distance: 0, stay: null, visits: [] };
  test("staying within 75 m keeps the clock running, moving on resets it", () => {
    const still = advance(start, [fix(1, 500), fix(5, 540), fix(12, 470), fix(20, 520, null, 30)], stations, profile);
    expect(still.stay!.since).toBe(1 * MIN);
    expect(advance(still, [fix(21, 600)], stations, profile).stay!.since).toBe(21 * MIN);
  });
  test("checks in on arrival, out on leaving, and stepping outside for a moment is one stop", () => {
    let journey = advance(start, [fix(10, 1950, "s1"), fix(12, 2000, "s1")], stations, profile);
    expect(journey.visits).toEqual([{ stationId: "s1", inAt: 10 * MIN, outAt: null }]);
    journey = advance(journey, [fix(14, 2110)], stations, profile);
    expect(journey.visits[0]!.outAt).toBe(14 * MIN);
    journey = advance(journey, [fix(15, 2050, "s1"), fix(20, 2200)], stations, profile);
    expect(journey.visits).toEqual([{ stationId: "s1", inAt: 10 * MIN, outAt: 20 * MIN }]);
  });
  test("a station passed between two signals is logged at the time the effort puts them there", () => {
    const { visits } = advance({ ...start, distance: 4000 }, [fix(60, 8000)], stations, profile);
    const share = flatMetres(profile, 4000, 6000) / flatMetres(profile, 4000, 8000);
    expect(visits).toEqual([{ stationId: "s2", inAt: Math.round(share * 60 * MIN), outAt: Math.round(share * 60 * MIN) }]);
  });
  test("the next station is the first one ahead that was not visited", () => {
    expect(nextStation(start, stations)!.id).toBe("s1");
    expect(nextStation({ distance: 1950, visits: [{ stationId: "s1", inAt: 0, outAt: null }] }, stations)!.id).toBe("s2");
    expect(nextStation({ distance: 10_000, visits: [] }, stations)).toBeNull();
  });
});

describe("reading packets", () => {
  const good = { bib_number: "100k-007", lat: -8.39, lng: 116.42, recorded_at: "2026-12-23T04:12:00Z" };
  test("one packet or a batch, with missing sensors as null", () => {
    expect(readPackets(good).packets[0]!.packet).toMatchObject({ bib_number: "100K-007", battery_pct: null, is_sos: false, recorded_at: Date.parse("2026-12-23T04:12:00Z") });
    expect(readPackets({ packets: [good, { ...good, heart_rate: 151.6 }] }).packets[1]!.packet.heart_rate).toBe(152);
  });
  test("a broken packet is reported and does not hold back the others", () => {
    const { packets, rejected } = readPackets({ packets: [{ ...good, lat: 97 }, good, { ...good, recorded_at: "yesterday" }, 5, { ...good, lat: null }] });
    expect(packets.map((p) => p.index)).toEqual([1]);
    expect(rejected.map((r) => r.index)).toEqual([0, 2, 3, 4]);
    expect(rejected[0]!.message).toMatch(/^lat: /);
  });
  test("an SOS may come without a position", () => {
    expect(readPackets({ bib_number: "7", recorded_at: good.recorded_at, is_sos: true }).packets).toHaveLength(1);
    expect(readPackets({ bib_number: "7", recorded_at: good.recorded_at }).rejected).toHaveLength(1);
  });
  test("refuses an empty batch and one that is too large", () => {
    expect(() => readPackets({ packets: [] })).toThrow();
    expect(() => readPackets({ packets: Array(501).fill(good) })).toThrow();
    expect(() => readPackets("hello")).toThrow();
  });
});
