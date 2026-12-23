import type { Course, Live, Track } from "@/lib/race/command";
import { arrivals, likelyPlace, timeMarks, usualStop } from "@/lib/race/forecast";
import { formatTime } from "@/lib/utils";
import type { Ahead } from "../map/race-map";

type Runner = Live["runners"][number];
/** Someone who called for help or is not moving has no expected way ahead, and drawing one would suggest they are fine. */
const MOVING = ["RACING", "AT_AID_STATION", "OFF_COURSE"];

export type Outlook = { ahead: Ahead; arrivals: { station: Course["stations"][number]; at: string; margin: number }[]; stopMinutes: number };

/** Where a runner is expected to be, and when: from their last signal, their own pace and the slopes still to come. */
export function outlookFor(course: Course, runner: Runner | undefined, track: Track | undefined): Outlook | null {
  if (!runner?.seen || !runner.flatKmh || !MOVING.includes(runner.status)) return null;
  const { profile } = course.route;
  const start = Date.parse(course.event.start);
  const walker = { distance: runner.distance, flatKmh: runner.flatKmh, at: (Date.parse(runner.seen) - start) / 1000 };
  const visited = new Set(track?.visits.map((v) => v.stationId));
  const stopSeconds = usualStop(track?.visits.map((v) => v.dwell) ?? []);
  const coming = arrivals(profile, course.stations.filter((s) => !visited.has(s.id)), walker, stopSeconds);
  const next = coming[0];
  if (!next) return null;
  return {
    ahead: {
      from: runner.distance, to: next.station.distance,
      marks: timeMarks(profile, walker, next.station.distance, start).map(({ m, at }) => ({ m, label: formatTime(new Date(start + at * 1000), course.event.timeZone) })),
      probably: runner.silent === null ? null : likelyPlace(profile, walker, runner.silent * 60),
    },
    arrivals: coming.map(({ station, at }) => ({ station, at: new Date(start + at * 1000).toISOString(), margin: Math.round((Date.parse(station.cutoff) - start) / 1000 - at) })),
    stopMinutes: Math.round(stopSeconds / 60),
  };
}
