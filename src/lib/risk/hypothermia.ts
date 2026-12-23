export type Weather = { temperatureC: number; windKmh: number; precipitationMmH: number };

/**
 * What the air feels like on skin, by the wind chill index Canada and the US publish. It is defined for 10 °C and colder
 * with wind above 4.8 km/h; outside that it is the air temperature.
 */
export function windChill({ temperatureC: t, windKmh: v }: Pick<Weather, "temperatureC" | "windKmh">): number {
  if (t > 10 || v <= 4.8) return t;
  const f = v ** 0.16;
  return 13.12 + 0.6215 * t - 11.37 * f + 0.3965 * t * f;
}

/** The thresholds of the brief. */
export const LIMITS = { stationaryMinutes: 15, elevationM: 2500, temperatureC: 6, paceDrop: 0.45 } as const;

export type Condition = { atStation: boolean; stayMinutes: number; elevationM: number; paceDrop: number | null; weather: Weather | null };

/**
 * 0 to 100: how much of what makes people hypothermic is present. Cold air and wind count most, then wet clothes, then a
 * body that has stopped or slowed and no longer makes heat. It orders alerts for people who decide; it diagnoses nobody.
 */
export function hypothermiaScore({ stayMinutes, paceDrop, weather }: Condition): number {
  if (!weather) return 0;
  const between = (value: number, most: number) => Math.min(most, Math.max(0, value));
  const cold = between((10 - windChill(weather)) * 3, 45);
  const wet = weather.precipitationMmH > 0.1 ? between(8 + weather.precipitationMmH * 4, 20) : 0;
  const still = between((stayMinutes / LIMITS.stationaryMinutes) * 10, 20);
  const slowing = between((paceDrop ?? 0) * 25, 15);
  return Math.round(cold + wet + still + slowing);
}

export type Risk = { type: "STATIONARY_DANGER" | "HYPOTHERMIA_RISK"; severity: "CRITICAL" | "HIGH"; score: number; description: string };

/** Null when the runner is fine. Without weather, someone who stops is still reported, only not as a cold risk. */
export function assessRisk(condition: Condition): Risk | null {
  const { atStation, stayMinutes, elevationM, paceDrop, weather } = condition;
  if (atStation) return null;
  const stopped = stayMinutes > LIMITS.stationaryMinutes;
  const slowing = paceDrop !== null && paceDrop > LIMITS.paceDrop;
  const cold = weather !== null && elevationM > LIMITS.elevationM && weather.temperatureC < LIMITS.temperatureC;
  if (!stopped && !(slowing && cold)) return null;

  const height = `${Math.round(elevationM).toLocaleString("en-US")} m`;
  const what = stopped ? `Has not moved for ${Math.floor(stayMinutes)} min at ${height}.` : `Pace down ${Math.round(paceDrop! * 100)}% at ${height}.`;
  const score = hypothermiaScore(condition);
  if (!cold) return { type: "STATIONARY_DANGER", severity: "HIGH", score, description: what };
  const rain = weather.precipitationMmH > 0.1 ? `, ${weather.precipitationMmH.toFixed(1)} mm of rain an hour` : "";
  return { type: "HYPOTHERMIA_RISK", severity: score >= 60 ? "CRITICAL" : "HIGH", score, description: `${what} Feels like ${Math.round(windChill(weather))}°C, wind ${Math.round(weather.windKmh)} km/h${rain}. Risk score ${score} of 100.` };
}
