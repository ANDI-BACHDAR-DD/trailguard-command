import { speedAt, stretchAt, travelSeconds, type Profile } from "../geo/course";

type Station = { id: string; kind: string; name: string; distance: number; cutoff: string };
/** Someone on the course. `at` is the race time of their last signal, in seconds since the start. */
export type Walker = { distance: number; flatKmh: number; at: number };

/** Where someone gets to after some seconds, at the pace each slope allows and a little slower every hour. */
export function reachAfter(profile: Profile, { distance, flatKmh, at }: Walker, seconds: number): number {
  const finish = profile.at(-1)!.dist_m;
  let [here, left] = [distance, seconds];
  for (let i = stretchAt(profile, here); left > 0 && here < finish; i++) {
    const end = profile[i + 1]!.dist_m;
    const metresPerSecond = speedAt(profile, here, flatKmh, at + seconds - left) / 3.6;
    const needed = (end - here) / metresPerSecond;
    if (needed >= left) return here + left * metresPerSecond;
    [here, left] = [end, left - needed];
  }
  return Math.min(here, finish);
}

/** How long a stop is taken to last: the middle one of those this runner made, or ten minutes before the first. */
export function usualStop(dwells: readonly (number | null)[]): number {
  const known = dwells.filter((d): d is number => d !== null && d > 60).sort((a, b) => a - b);
  return known[Math.floor(known.length / 2)] ?? 600;
}

/** Race time at every station still ahead. Stops on the way are included, because leaving them out makes the finish hours too early. */
export function arrivals<S extends Station>(profile: Profile, stations: readonly S[], walker: Walker, stopSeconds: number): { station: S; at: number }[] {
  let { distance, at } = walker;
  return stations.filter((s) => s.distance > walker.distance + 1).map((station, i) => {
    at += (i ? stopSeconds : 0) + travelSeconds(profile, distance, station.distance, walker.flatKmh, at + (i ? stopSeconds : 0));
    distance = station.distance;
    return { station, at };
  });
}

const STEPS_MIN = [10, 15, 30, 60, 120];
const MOST_MARKS = 6;

/** Places on the way ahead at round clock times (14:30, 15:00), at most six. `start` is the start of the race in milliseconds. */
export function timeMarks(profile: Profile, walker: Walker, to: number, start: number): { m: number; at: number }[] {
  const seconds = travelSeconds(profile, walker.distance, to, walker.flatKmh, walker.at);
  const step = (STEPS_MIN.find((min) => seconds / 60 / min <= MOST_MARKS) ?? 240) * 60;
  const marks: { m: number; at: number }[] = [];
  const clock = start / 1000 + walker.at;
  for (let t = (Math.floor(clock / step) + 1) * step; t < clock + seconds - step / 4; t += step) marks.push({ m: reachAfter(profile, walker, t - clock), at: t - start / 1000 });
  return marks;
}

/** Where someone out of contact most likely is by now: as fast as usual, and a quarter slower or faster. */
export function likelyPlace(profile: Profile, walker: Walker, silentSeconds: number): { from: number; likely: number; to: number } {
  const after = (share: number) => reachAfter(profile, { ...walker, flatKmh: walker.flatKmh * share }, silentSeconds);
  return { from: after(0.75), likely: after(1), to: after(1.25) };
}
