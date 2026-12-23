import { travelSeconds, type Profile } from "../geo/course";

export type CotStatus = "ON_TRACK" | "AT_RISK" | "MISSED";
const MARGIN_SECONDS = 20 * 60;

/**
 * Will this runner reach the next station before it closes? Uses the slope of every 100 m still to go, because the same
 * 10 km takes one hour down a valley and three up a volcano.
 */
export function projectCutoff({ profile, from, to, flatKmh, elapsedSeconds, cutoffSeconds }: {
  profile: Profile; from: number; to: number; flatKmh: number; elapsedSeconds: number; cutoffSeconds: number;
}): { etaSeconds: number; status: CotStatus } {
  const etaSeconds = elapsedSeconds + travelSeconds(profile, from, to, flatKmh, elapsedSeconds);
  const margin = cutoffSeconds - etaSeconds;
  return { etaSeconds, status: margin < 0 ? "MISSED" : margin < MARGIN_SECONDS ? "AT_RISK" : "ON_TRACK" };
}
