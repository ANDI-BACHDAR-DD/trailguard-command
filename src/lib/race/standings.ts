type Entry = { bib: string; gender: "M" | "F" | null; status: string; distance: number; finishedAt: string | null };

/**
 * The order of the race: finishers by time, then everyone on the course by how far along the trail they are, then those
 * who stopped. Places are given overall and among women or men. Whoever stopped has none.
 */
export function rank<R extends Entry>(field: readonly R[]): (R & { place: number | null; genderPlace: number | null })[] {
  const group = (r: Entry) => (r.status === "DNF" ? 2 : r.finishedAt ? 0 : 1);
  const order = [...field].sort((a, b) => group(a) - group(b) || (a.finishedAt && b.finishedAt ? a.finishedAt.localeCompare(b.finishedAt) : b.distance - a.distance) || a.bib.localeCompare(b.bib));
  const counted = { all: 0, M: 0, F: 0 };
  return order.map((r) => {
    if (r.status === "DNF") return { ...r, place: null, genderPlace: null };
    return { ...r, place: ++counted.all, genderPlace: r.gender && ++counted[r.gender] };
  });
}
