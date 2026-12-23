import type { Live } from "@/lib/race/command";

export type LiveRunner = Live["runners"][number];
export type Mark = "ok" | "lost" | "warn" | "critical" | "stopped";

/** How urgent a runner is. Colour and shape change together, so it can be read without telling red from green. */
export function markOf(r: Pick<LiveRunner, "status" | "cutoff" | "silent">): Mark {
  if (r.status === "SOS_EMERGENCY" || r.status === "HYPOTHERMIA_RISK") return "critical";
  if (r.status === "DNF") return "stopped";
  if (r.status === "OFF_COURSE" || r.status === "STATIONARY_DANGER") return "warn";
  if (r.silent !== null) return "lost";
  return r.status === "FINISHED" || r.cutoff === "ON_TRACK" ? "ok" : "warn";
}
/** What the map needs to know about a runner. */
export type MapRunner = { id: string; name: string; bib: string; distance: number; lng: number | null; lat: number | null; mark: Mark };
export const MARKS: Record<Mark, { label: string; shape: string; hex: string }> = {
  ok: { label: "On schedule", shape: "size-3.5 rounded-full bg-ok", hex: "#14693f" },
  lost: { label: "Out of contact", shape: "size-3.5 rounded-full bg-white border-[3.5px] !border-[#d97a00]", hex: "#d97a00" },
  warn: { label: "Needs attention", shape: "size-3.5 rotate-45 bg-[#d65f00]", hex: "#d65f00" },
  critical: { label: "Emergency", shape: "size-5 rounded-full bg-[#c81e1e] pulse", hex: "#c81e1e" },
  stopped: { label: "Withdrew", shape: "size-3 bg-muted", hex: "#4b5d55" },
};

const URGENCY: Mark[] = ["critical", "warn", "lost", "ok", "stopped"];
export const byUrgency = (a: LiveRunner, b: LiveRunner) => URGENCY.indexOf(markOf(a)) - URGENCY.indexOf(markOf(b)) || b.distance - a.distance;
