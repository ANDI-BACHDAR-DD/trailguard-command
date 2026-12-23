import { expect, test } from "vitest";
import { safeNext } from "@/lib/safe-next";
import { formatClock, formatPace, formatTime, plural } from "@/lib/utils";

test("race clock and pace", () => {
  expect([0, 59, 25_560, 136_800].map(formatClock)).toEqual(["0:00", "0:00", "7:06", "38:00"]);
  expect([5.333, 9.999, 14].map(formatPace)).toEqual(["5:20", "10:00", "14:00"]);
  expect([plural(1, "runner"), plural(1422, "GPS point")]).toEqual(["1 runner", "1,422 GPS points"]);
});
test("times are local to the race, with a weekday once it is no longer the first day", () => {
  const start = new Date("2026-12-23T01:00:00Z");
  expect(formatTime(start, "Asia/Makassar", start)).toBe("09:00");
  expect(formatTime(new Date("2026-12-23T16:30:00Z"), "Asia/Makassar", start)).toMatch(/^Thu,? 00:30$/);
});
test("after login, only paths inside the app are followed", () => {
  expect([undefined, "https://evil.example", "//evil.example", "/dashboard/../x", "/dashboard"].map(safeNext)).toEqual(Array(5).fill("/dashboard"));
});
