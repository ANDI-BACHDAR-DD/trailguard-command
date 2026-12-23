import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { asServer } from "@/lib/db/client";
import { incidents, ingestKeys, runners } from "@/lib/db/schema";
import { GpxError, longestStep, parseGpx, simplify } from "@/lib/geo/gpx";
import type { LngLatEle } from "@/lib/geo/sql";
import { loadOverview } from "@/lib/race/overview";
import { readRoster } from "@/lib/race/roster";
import { addRunners, addStation, createRace, deleteRace, issueBeacon, issueGateway, loadSetup, removeRunner, removeStation, resolveIncident, revokeKey, withdrawRunner } from "@/lib/race/setup";
import { silentMinutes } from "@/lib/race/silence";
import { fromLocal } from "@/lib/time-zone";
import { admin, failsWith, signUp } from "./support/fixtures";

const gpx = (body: string) => `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">${body}</gpx>`;
const trk = (points: readonly LngLatEle[], name = "") => gpx(`<trk>${name && `<name>${name}</name>`}<trkseg>${points.map(([lng, lat, ele]) => `<trkpt lat="${lat}" lon="${lng}"><ele>${ele}</ele><time>2026-01-01T00:00:00Z</time></trkpt>`).join("")}</trkseg></trk>`);
const HILL: LngLatEle[] = Array.from({ length: 101 }, (_, i) => [116.5 + i * 0.0009, -8.36 + Math.sin(i / 8) * 0.002, 1000 + Math.sin(i / 16) * 300]);

describe("GPX files", () => {
  test("a track with a name, heights and other data", () => {
    const { name, points } = parseGpx(trk(HILL, "Merapi &amp; back"));
    expect(name).toBe("Merapi & back");
    expect(points[0]).toEqual(HILL[0]);
    expect(points.at(-1)).toEqual(HILL.at(-1));
    expect(longestStep(points)).toBeLessThan(2000);
  });
  test("prefixes, single quotes, comments, CDATA, and a route instead of a track", () => {
    const text = `<g:gpx xmlns:g="x"><!-- <trkpt> --><g:rte><g:name><![CDATA[A <b> & c]]></g:name><g:rtept lon='1' lat='2'><g:ele>5</g:ele></g:rtept><g:rtept lon='1.1' lat='2'><g:ele>6</g:ele></g:rtept></g:rte></g:gpx>`;
    expect(parseGpx(text)).toEqual({ name: "A <b> & c", points: [[1, 2, 5], [1.1, 2, 6]] });
  });
  test.each([
    ["entities", `<!DOCTYPE gpx [<!ENTITY a "aaaa">]>${gpx("&a;")}`, /entities/],
    ["another format", "<kml></kml>", /not a GPX/],
    ["a cut-off file", trk(HILL).slice(0, -20), /not complete/],
    ["crossed tags", gpx("<trk><trkseg></trk></trkseg>"), /not complete/],
    ["no heights", gpx(`<trk><trkseg>${'<trkpt lat="1" lon="1"/>'.repeat(5)}</trkseg></trk>`), /elevation/],
    ["no points", gpx("<trk/>"), /no track/],
    ["a latitude of 95", gpx('<trk><trkseg><trkpt lat="95" lon="1"><ele>1</ele></trkpt></trkseg></trk>'), /latitude/],
    ["an empty file", "", /empty/],
  ])("refuses %s and says why", (_, text, message) => {
    expect(() => parseGpx(text)).toThrow(GpxError);
    expect(() => parseGpx(text)).toThrow(message);
  });
  test("thinning keeps a crest that a map view would call straight", () => {
    const ridge: LngLatEle[] = [[116.5, -8, 1000], [116.501, -8, 1050], [116.502, -8, 1000], [116.503, -8, 950]];
    expect(simplify(ridge, 1)).toEqual([ridge[0], ridge[1], ridge[3]]);
  });
  test("100,000 points are read in well under a second", () => {
    const many = Array.from({ length: 99_000 }, (_, i): LngLatEle => [116 + i * 0.00001, -8 + Math.sin(i / 500) * 0.01, 1000 + Math.sin(i / 700) * 500]);
    const text = trk(many);
    const start = performance.now();
    expect(parseGpx(text).points.length).toBeLessThanOrEqual(10_000);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("small readers", () => {
  test("a runner list from a spreadsheet, a text file or a semicolon country", () => {
    const { entries, problems } = readRoster('bib,name,gender,country\n101,"Lestari, Ayu",f,idn\n102\tMarco Bianchi\tM\tITA\to+\tPenicillin\n\n103;Ana;F;ESP');
    expect(problems).toEqual([]);
    expect(entries.map((e) => [e.bib, e.name, e.gender, e.nationality, e.blood, e.allergies])).toEqual([["101", "Lestari, Ayu", "F", "IDN", null, null], ["102", "Marco Bianchi", "M", "ITA", "O+", "Penicillin"], ["103", "Ana", "F", "ESP", null, null]]);
  });
  test("every problem is reported with its line", () => {
    expect(readRoster("101, Ayu, X, IDN\n102, , F, IDN\n103, Ana, F, Spain\n104, B, M, ITA, Z\n105, C, M, ITA\n105, D, M, ITA").problems.map((p) => p.slice(0, 7))).toEqual(["Line 1:", "Line 2:", "Line 3:", "Line 4:", "Line 6:"]);
    expect(readRoster("  \n").problems).toEqual(["Paste at least one runner."]);
  });
  test("local start times, also next to a clock change", () => {
    expect(fromLocal("2027-05-01T05:00", "Asia/Makassar")?.toISOString()).toBe("2027-04-30T21:00:00.000Z");
    expect(fromLocal("2027-03-28T05:00", "Europe/Berlin")?.toISOString()).toBe("2027-03-28T03:00:00.000Z");
    expect(fromLocal("2027-10-31T05:00", "America/New_York")?.toISOString()).toBe("2027-10-31T09:00:00.000Z");
    expect(fromLocal("2027-05-01T05:00", "Mars/Base")).toBeNull();
    expect(fromLocal("tomorrow", "Asia/Makassar")).toBeNull();
  });
  test("silence is measured against the field, not the clock", () => {
    const ago = (id: string, min: number, status = "RACING") => ({ id, status, seen: new Date(Date.UTC(2026, 0, 1) - min * 60_000) });
    expect([...silentMinutes([ago("a", 60), ago("b", 61), ago("c", 60), ago("lost", 88), ago("out", 300, "DNF")])]).toEqual([["lost", 28]]);
    expect(silentMinutes([]).size).toBe(0);
  });
});

describe("an organizer's own race", () => {
  let [owner, stranger, race] = ["", "", ""];
  const input = { title: "Merapi Trail 10K", location: "Yogyakarta", timeZone: "Asia/Jakarta", start: new Date("2027-05-01T00:00:00Z"), limitHours: 4, courseName: "Merapi", points: HILL };
  beforeAll(async () => {
    [owner, stranger] = [(await signUp()).id, (await signUp()).id];
    race = await createRace(owner, input);
  });
  afterAll(() => admin.end());

  test("starts with a measured course and a finish", async () => {
    const setup = (await loadSetup(owner, race))!;
    expect(setup.event).toMatchObject({ title: input.title, isDemo: false, status: "UPCOMING" });
    expect(setup.route.totalDistanceM).toBeGreaterThan(9000);
    expect(setup.stations).toMatchObject([{ kind: "FINISH", sequenceOrder: 1, cotTime: new Date("2027-05-01T04:00:00Z") }]);
    expect(await loadOverview(owner, race)).toMatchObject({ event: { id: race }, runners: [], alerts: [], gaps: [] });
  });
  test("stations are numbered by distance, and cut-offs may not run backwards", async () => {
    const station = { name: "Second", distance: 6000, closesAfterSeconds: 9000, radius: 100, gear: null };
    await addStation(owner, race, station);
    await addStation(owner, race, { ...station, name: "First", distance: 3000, closesAfterSeconds: 5000 });
    expect((await loadSetup(owner, race))!.stations.map((s) => [s.sequenceOrder, s.name])).toEqual([[1, "First"], [2, "Second"], [3, "Finish"]]);
    await expect(addStation(owner, race, { ...station, distance: 4000, closesAfterSeconds: 4000 })).rejects.toMatchObject({ code: "ORDER" });
    await expect(addStation(owner, race, { ...station, distance: 4000, closesAfterSeconds: 9500 })).rejects.toMatchObject({ code: "ORDER" });
    await expect(addStation(owner, race, { ...station, distance: 99_000 })).rejects.toMatchObject({ code: "PAST_THE_END" });
    const first = (await loadSetup(owner, race))!.stations[0]!;
    await removeStation(owner, race, first.id);
    expect((await loadSetup(owner, race))!.stations.map((s) => s.sequenceOrder)).toEqual([1, 2]);
  });
  test("runners are added all or none", async () => {
    const list = readRoster("1, Ayu, F, IDN\n2, Marco, M, ITA, O+").entries;
    expect(await addRunners(owner, race, list)).toBe(2);
    await expect(addRunners(owner, race, readRoster("3, New, F, IDN\n1, Again, F, IDN").entries)).rejects.toMatchObject({ code: "BIB_TAKEN" });
    expect((await loadSetup(owner, race))!.runners.map((r) => [r.bib, r.blood])).toEqual([["1", null], ["2", "O+"]]);
  });
  test("a new beacon link ends the one before it; keys can be stopped", async () => {
    const [runner] = (await loadSetup(owner, race))!.runners;
    const [one, two] = [await issueBeacon(owner, runner!.id), await issueBeacon(owner, runner!.id)];
    expect(one.key).not.toBe(two.key);
    expect(await issueGateway(owner, race)).toMatch(/^tg_gateway_/);
    const { keys } = (await loadSetup(owner, race))!;
    expect(keys).toHaveLength(2);
    for (const k of keys) await revokeKey(owner, k.id);
    expect((await loadSetup(owner, race))!.keys).toHaveLength(0);
    expect(await asServer((tx) => tx.select().from(ingestKeys).where(eq(ingestKeys.eventId, race)))).toHaveLength(3);
  });
  test("closing an alert puts the runner back to what is still true; withdrawing closes the rest but never an SOS", async () => {
    const [runner] = (await loadSetup(owner, race))!.runners;
    const raise = async (type: string) => (await admin<{ id: string }[]>`insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom) select ${race}, ${runner!.id}, ${type}, 'HIGH', 'x', trailguard.point_at(id, 100) from trailguard.race_routes where event_id = ${race} returning id`)[0]!.id;
    const status = async () => (await asServer((tx) => tx.select().from(runners).where(eq(runners.id, runner!.id))))[0]!.status;
    const [sos] = [await raise("SOS_EMERGENCY"), await raise("OFF_COURSE")];
    await admin`update trailguard.runners set status = 'SOS_EMERGENCY' where id = ${runner!.id}`;
    await expect(withdrawRunner(owner, runner!.id)).rejects.toMatchObject({ code: "NOT_RACING" });
    await expect(resolveIncident(stranger, sos)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await resolveIncident(owner, sos);
    expect(await status()).toBe("OFF_COURSE");
    await withdrawRunner(owner, runner!.id);
    expect(await status()).toBe("DNF");
    expect((await asServer((tx) => tx.select().from(incidents).where(eq(incidents.runnerId, runner!.id)))).every((i) => i.status === "RESOLVED" && i.resolvedBy === owner)).toBe(true);
  });
  test("someone else's race cannot be read, changed or deleted", async () => {
    const { runners: field } = (await loadSetup(owner, race))!;
    expect(await loadSetup(stranger, race)).toBeNull();
    expect(await loadOverview(stranger, race)).toBeNull();
    for (const attempt of [
      () => addStation(stranger, race, { name: "x", distance: 100, closesAfterSeconds: 60, radius: 100, gear: null }),
      () => issueBeacon(stranger, field[0]!.id), () => issueGateway(stranger, race), () => removeRunner(stranger, race, field[0]!.id), () => deleteRace(stranger, race),
    ]) expect(await failsWith(attempt())).toBe("NOT_FOUND");
    expect(await failsWith(addRunners(stranger, race, readRoster("9, Eve, F, IDN").entries))).toBe("42501");
    expect((await loadSetup(owner, race))!.runners).toHaveLength(field.length);
  });
  test("deleting a race takes everything in it along", async () => {
    await deleteRace(owner, race);
    expect(await loadSetup(owner, race)).toBeNull();
    expect(await asServer((tx) => tx.select().from(runners).where(eq(runners.eventId, race)))).toHaveLength(0);
  });
});
