import course from "../../../data/rinjani-100k.json";
import { profileOf } from "../geo/distance";
import type { LngLatEle } from "../geo/sql";
import { simulateRunner } from "../race/simulate";
import { FINISH, RUNNERS, STATIONS } from "./data";

/** The demo race for the front page, worked out while the page is built: no database and always the same. */
export function previewRace(hours: number) {
  const profile = profileOf(course as unknown as LngLatEle[]);
  const stops = STATIONS.map((s, i) => ({ sequence: i + 1, distance: s.distance, dwellSeconds: s.dwellMinutes * 60 }));
  const runners = RUNNERS.map((r) => {
    const { distance } = simulateRunner({ profile, stops, flatKmh: r.flatKmh, until: hours * 3600, fixEvery: Infinity, retiresAt: r.retiresAt });
    return { bib: r.bib, name: r.name, distance, state: r.retiresAt ? ("stopped" as const) : ("ok" as const) };
  });
  const stations = [...STATIONS.map((s, i) => ({ sequence: i + 1, name: s.name, distance: s.distance, kind: "AID_STATION" as const })), { sequence: 7, name: FINISH.name, distance: profile.at(-1)!.dist_m, kind: "FINISH" as const }];
  return { profile, stations, runners };
}
