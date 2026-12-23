/** The moment a wall clock in a time zone shows a local time like "2027-05-01T05:00". Null for a zone or time that does not exist. */
export function fromLocal(local: string, timeZone: string): Date | null {
  const wanted = Date.parse(`${local}:00Z`);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) || Number.isNaN(wanted)) return null;
  let shown: (at: number) => number;
  try {
    const format = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" });
    shown = (at) => Date.parse(`${format.format(at).replace(" ", "T")}Z`);
  } catch {
    return null;
  }
  // The offset is looked up at the guess and corrected once, which settles it even next to a clock change.
  let at = wanted - (shown(wanted) - wanted);
  at -= shown(at) - wanted;
  return new Date(at);
}
