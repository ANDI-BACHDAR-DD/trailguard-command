import type { PublicRace, PublicStatus } from "@/lib/race/public";

export const STATUS: Record<PublicStatus, string> = { RACING: "Racing", AT_AID_STATION: "At aid station", FINISHED: "Finished", DNF: "Withdrew" };
export const whereabouts = (s: PublicRace["stations"][number]) => (s.kind === "FINISH" ? "finished" : `reached ${s.name}`);
