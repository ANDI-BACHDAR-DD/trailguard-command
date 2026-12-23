import type { ProfileRunner } from "@/components/course/course-profile";

type Status = "RACING" | "AT_AID_STATION" | "OFF_COURSE" | "STATIONARY_DANGER" | "HYPOTHERMIA_RISK" | "SOS_EMERGENCY" | "FINISHED" | "DNF";
export const STATUS_LABEL: Record<Status, string> = {
  RACING: "Racing", AT_AID_STATION: "At aid station", OFF_COURSE: "Off course", STATIONARY_DANGER: "Not moving", HYPOTHERMIA_RISK: "Hypothermia risk", SOS_EMERGENCY: "SOS", FINISHED: "Finished", DNF: "Withdrew",
};
export const INCIDENT_LABEL = {
  SOS_EMERGENCY: "SOS", OFF_COURSE: "Off course", HYPOTHERMIA_RISK: "Hypothermia risk", STATIONARY_DANGER: "Not moving", PROJECTED_COT_MISS: "Likely to miss a cut-off",
} as const;
export const CUTOFF_LABEL = { ON_TRACK: "On schedule", AT_RISK: "Under 20 min to spare", MISSED: "Projected to miss" } as const;
export const SAR_LABEL = { MEDIC: "Medics", SWEEPER: "Sweepers", EVAC_TEAM: "Evacuation team" } as const;

export const runnerState = (r: { status: Status; cutoff: keyof typeof CUTOFF_LABEL }): ProfileRunner["state"] =>
  r.status === "DNF" ? "stopped" : r.status === "FINISHED" ? "ok" : r.cutoff === "ON_TRACK" ? "ok" : "warn";
