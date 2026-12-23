/** Later than this, a beacon counts as out of contact. The same three minutes that make a dead zone. */
const SILENT_MS = 180_000;

/**
 * Minutes each runner has been out of contact, for those who are. Measured against the middle of the field's latest
 * signals and not against the clock: when nobody is heard, the connection is down, and marking everyone would hide the
 * one runner who really is in a dead zone.
 */
export function silentMinutes(runners: readonly { id: string; status: string; seen: Date | null }[]): Map<string, number> {
  const racing = runners.filter((r) => r.seen && r.status !== "DNF" && r.status !== "FINISHED");
  const times = racing.map((r) => r.seen!.getTime()).sort((a, b) => a - b);
  const middle = times[Math.floor(times.length / 2)] ?? 0;
  return new Map(racing.filter((r) => middle - r.seen!.getTime() > SILENT_MS).map((r) => [r.id, Math.round((middle - r.seen!.getTime()) / 60_000)]));
}
