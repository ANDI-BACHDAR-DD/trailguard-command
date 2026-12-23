import { STORY } from "./story";

export const LENGTH_MS = STORY.minutes * 60_000;

export type Simulation = { from: string; clock: string; running: boolean };

/** Where the simulated race is, or null for a race that runs on real time. */
export function simulationOf(e: { simFrom: Date | null; simClock: Date | null }): Simulation | null {
  if (!e.simFrom || !e.simClock) return null;
  return { from: e.simFrom.toISOString(), clock: e.simClock.toISOString(), running: e.simClock.getTime() < e.simFrom.getTime() + LENGTH_MS };
}
