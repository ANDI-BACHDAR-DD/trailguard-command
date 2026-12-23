import { speedAt, stretchAt, type Profile } from "../geo/course";

export type Stop = { sequence: number; distance: number; dwellSeconds: number };
export type Visit = { sequence: number; inAt: number; outAt: number | null };
/** Seconds since the start, metres from the start. */
export type Fix = { at: number; distance: number; speedKmh: number };

/**
 * One runner's race from the start until `until` seconds later: running at the speed the slope allows, resting at each
 * aid station. Deterministic, so the same runner is always at the same place at the same time.
 */
export function simulateRunner({ profile, stops, flatKmh, until, fixEvery, fixesFrom = 0, retiresAt }: {
  profile: Profile; stops: readonly Stop[]; flatKmh: number; until: number; fixEvery: number; fixesFrom?: number; retiresAt?: number | undefined;
}): { distance: number; visits: Visit[]; fixes: Fix[]; resting: boolean; finishedAt: number | null } {
  const finish = profile.at(-1)!.dist_m;
  const visits: Visit[] = [];
  const fixes: Fix[] = [];
  let [at, distance, nextFix] = [0, 0, Math.ceil(fixesFrom / fixEvery) * fixEvery];
  // Records every fix due before `end`, during a stretch covered at one speed.
  const record = (end: number, speedKmh: number) => {
    for (; nextFix <= end && nextFix <= until; nextFix += fixEvery) {
      if (nextFix >= at) fixes.push({ at: nextFix, distance: distance + ((nextFix - at) * speedKmh) / 3.6, speedKmh });
    }
  };

  while (at < until && distance < finish) {
    const stop = stops[visits.length];
    if (stop && distance >= stop.distance) {
      const leaves = retiresAt === stop.sequence ? Infinity : at + stop.dwellSeconds;
      visits.push({ sequence: stop.sequence, inAt: at, outAt: leaves <= until ? leaves : null });
      record(Math.min(leaves, until), 0);
      if (leaves > until) return { distance, visits, fixes, resting: true, finishedAt: null };
      at = leaves;
      continue;
    }
    const speedKmh = speedAt(profile, distance, flatKmh, at);
    const end = Math.min(profile[stretchAt(profile, distance) + 1]!.dist_m, stop?.distance ?? finish);
    const seconds = Math.min((end - distance) / (speedKmh / 3.6), until - at);
    record(at + seconds, speedKmh);
    // Landing exactly on `end` keeps rounding from leaving a runner a hair short of a station forever.
    distance = at + seconds >= until ? distance + (seconds * speedKmh) / 3.6 : end;
    at += seconds;
  }
  return { distance, visits, fixes, resting: false, finishedAt: distance >= finish ? at : null };
}

/** The flat speed that puts a runner at `target` metres after `until` seconds. Found by halving: faster always means further. */
export function flatSpeedFor(target: number, options: Omit<Parameters<typeof simulateRunner>[0], "flatKmh" | "fixEvery">): number {
  let [low, high] = [1, 25];
  for (let i = 0; i < 40; i++) {
    const middle = (low + high) / 2;
    if (simulateRunner({ ...options, flatKmh: middle, fixEvery: Infinity }).distance < target) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
