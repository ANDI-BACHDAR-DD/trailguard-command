import { boolean, doublePrecision, integer, jsonb, pgSchema, real, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Profile } from "../geo/course";

// Mirrors supabase/migrations, which is the source of truth. Geometry columns are left out on purpose: they are only
// ever read and written by SQL that calls PostGIS, never carried through JavaScript as opaque bytes.
export const trailguard = pgSchema("trailguard");
const at = (name: string) => timestamp(name, { withTimezone: true });
const id = () => uuid("id").primaryKey().defaultRandom();

export const eventStatus = trailguard.enum("event_status", ["UPCOMING", "LIVE", "COMPLETED"]);
export const stationKind = trailguard.enum("station_kind", ["AID_STATION", "FINISH"]);
export const runnerStatus = trailguard.enum("runner_status", ["RACING", "AT_AID_STATION", "OFF_COURSE", "STATIONARY_DANGER", "HYPOTHERMIA_RISK", "SOS_EMERGENCY", "FINISHED", "DNF"]);
export const cotStatus = trailguard.enum("cot_status", ["ON_TRACK", "AT_RISK", "MISSED"]);
export const sarType = trailguard.enum("sar_type", ["MEDIC", "SWEEPER", "EVAC_TEAM"]);
export const sarStatus = trailguard.enum("sar_status", ["AVAILABLE", "DISPATCHED"]);
export const incidentType = trailguard.enum("incident_type", ["SOS_EMERGENCY", "OFF_COURSE", "HYPOTHERMIA_RISK", "STATIONARY_DANGER", "PROJECTED_COT_MISS"]);
export const severity = trailguard.enum("severity", ["CRITICAL", "HIGH", "MEDIUM"]);
export const incidentStatus = trailguard.enum("incident_status", ["OPEN", "DISPATCHED", "RESOLVED"]);

export const profiles = trailguard.table("profiles", {
  id: uuid("id").primaryKey(), email: text("email").notNull(), fullName: text("full_name").notNull(),
  demoSeededAt: at("demo_seeded_at"), createdAt: at("created_at").notNull().defaultNow(),
});

export const events = trailguard.table("events", {
  id: id(), organizerId: uuid("organizer_id").notNull(), title: text("title").notNull(), slug: text("slug").notNull(), location: text("location").notNull(),
  timeZone: text("time_zone").notNull().default("UTC"), startTime: at("start_time").notNull(), status: eventStatus("status").notNull().default("UPCOMING"),
  isDemo: boolean("is_demo").notNull().default(false), isPublic: boolean("is_public").notNull().default(false),
  simFrom: at("sim_from"), simClock: at("sim_clock"), simTickedAt: at("sim_ticked_at"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const raceRoutes = trailguard.table("race_routes", {
  id: id(), eventId: uuid("event_id").notNull(), name: text("name").notNull(), attribution: text("attribution").notNull().default(""),
  totalDistanceM: doublePrecision("total_distance_m").notNull(), elevationGainM: integer("elevation_gain_m").notNull(), elevationLossM: integer("elevation_loss_m").notNull(),
  elevationProfile: jsonb("elevation_profile").$type<Profile>().notNull(), createdAt: at("created_at").notNull().defaultNow(),
});

export const aidStations = trailguard.table("aid_stations", {
  id: id(), eventId: uuid("event_id").notNull(), kind: stationKind("kind").notNull().default("AID_STATION"), name: text("name").notNull(),
  sequenceOrder: integer("sequence_order").notNull(), distanceFromStartM: doublePrecision("distance_from_start_m").notNull(), elevationM: integer("elevation_m").notNull(),
  geofenceRadiusM: integer("geofence_radius_m").notNull().default(100), cotTime: at("cot_time").notNull(), gearNote: text("gear_note"),
});

export const runners = trailguard.table("runners", {
  id: id(), eventId: uuid("event_id").notNull(), bibNumber: text("bib_number").notNull(), fullName: text("full_name").notNull(),
  gender: text("gender").$type<"M" | "F">().notNull(), nationality: text("nationality").notNull(),
  bloodType: text("blood_type"), allergies: text("allergies"), emergencyContactName: text("emergency_contact_name"), emergencyContactPhone: text("emergency_contact_phone"),
  status: runnerStatus("status").notNull().default("RACING"), distanceAlongRouteM: doublePrecision("distance_along_route_m").notNull().default(0),
  currentElevationM: integer("current_elevation_m").notNull().default(0), gapPaceMinPerKm: doublePrecision("gap_pace_min_per_km"),
  projectedNextCotStatus: cotStatus("projected_next_cot_status").notNull().default("ON_TRACK"), batteryPct: integer("battery_pct").notNull().default(100),
  heartRate: integer("heart_rate"), lastSeenAt: at("last_seen_at"), flatKmh: doublePrecision("flat_kmh"), nextStationEta: at("next_station_eta"),
  stayLat: doublePrecision("stay_lat"), stayLng: doublePrecision("stay_lng"), staySince: at("stay_since"),
});

export const telemetryPoints = trailguard.table("telemetry_points", {
  id: id(), runnerId: uuid("runner_id").notNull(), eventId: uuid("event_id").notNull(), speedKmh: doublePrecision("speed_kmh"),
  isInterpolated: boolean("is_interpolated").notNull().default(false), recordedAt: at("recorded_at").notNull(), distanceM: doublePrecision("distance_m"), offsetM: doublePrecision("offset_m"),
});

export const checkpointLogs = trailguard.table("checkpoint_logs", {
  id: id(), eventId: uuid("event_id").notNull(), runnerId: uuid("runner_id").notNull(), aidStationId: uuid("aid_station_id").notNull(),
  inTime: at("in_time").notNull(), outTime: at("out_time"), dwellSeconds: integer("dwell_seconds"),
});

export const sarUnits = trailguard.table("sar_units", {
  id: id(), eventId: uuid("event_id").notNull(), callsign: text("callsign").notNull(), unitType: sarType("unit_type").notNull(),
  status: sarStatus("status").notNull().default("AVAILABLE"), currentDistanceM: doublePrecision("current_distance_m").notNull().default(0), updatedAt: at("updated_at").notNull().defaultNow(),
});

export const incidents = trailguard.table("incidents", {
  id: id(), eventId: uuid("event_id").notNull(), runnerId: uuid("runner_id").notNull(), type: incidentType("type").notNull(), severity: severity("severity").notNull(),
  description: text("description").notNull(), assignedSarId: uuid("assigned_sar_id"), status: incidentStatus("status").notNull().default("OPEN"),
  createdAt: at("created_at").notNull().defaultNow(), resolvedAt: at("resolved_at"), resolvedBy: uuid("resolved_by"), dispatchedAt: at("dispatched_at"), arrivalEta: at("arrival_eta"),
});

export const signalGaps = trailguard.table("signal_gaps", {
  id: id(), eventId: uuid("event_id").notNull(), runnerId: uuid("runner_id").notNull(), startedAt: at("started_at").notNull(), endedAt: at("ended_at").notNull(),
  fromM: doublePrecision("from_m").notNull(), toM: doublePrecision("to_m").notNull(), gainM: integer("gain_m").notNull(), confidence: real("confidence").notNull(), createdAt: at("created_at").notNull().defaultNow(),
});

export const ingestKeys = trailguard.table("ingest_keys", {
  id: id(), eventId: uuid("event_id").notNull(), runnerId: uuid("runner_id"), keyPrefix: text("key_prefix").notNull(), keyHash: text("key_hash").notNull(),
  lastUsedAt: at("last_used_at"), revokedAt: at("revoked_at"), createdAt: at("created_at").notNull().defaultNow(),
});
