import "server-only";
import { z } from "zod";
import { cached } from "../cached";
import { distance3d } from "../geo/distance";
import type { Weather } from "./hypothermia";

export type WeatherPlace = { name: string; lat: number; lng: number; elevation: number };
export type PlaceWeather = WeatherPlace & Weather & { at: string };

const CACHE_SECONDS = 15 * 60;
/** Positions wait for this, so it has to be short. Without an answer they are judged without weather. */
const TIMEOUT_MS = 2500;
/** Air cools by about 6.5 °C for every kilometre up. */
const LAPSE_C_PER_M = 0.0065;

const answer = z.object({ current: z.object({ time: z.string(), interval: z.number().positive(), temperature_2m: z.number(), wind_speed_10m: z.number(), precipitation: z.number() }) });

/** The weather now at up to 30 places, from Open-Meteo. Elevation is sent along, so a summit gets the summit's temperature and not the valley's. */
async function fetchWeather(places: readonly WeatherPlace[]): Promise<PlaceWeather[]> {
  const list = (pick: (p: WeatherPlace) => number, digits: number) => places.map((p) => pick(p).toFixed(digits)).join(",");
  const url = new URL("/v1/forecast", process.env.OPEN_METEO_URL ?? "https://api.open-meteo.com");
  url.search = new URLSearchParams({
    latitude: list((p) => p.lat, 4), longitude: list((p) => p.lng, 4), elevation: list((p) => p.elevation, 0),
    current: "temperature_2m,wind_speed_10m,precipitation", wind_speed_unit: "kmh", timezone: "UTC",
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!response.ok) throw new Error(`Open-Meteo answered ${response.status}`);
  const body: unknown = await response.json();
  // One place comes back as an object, several as an array.
  const rows = z.array(answer).length(places.length).parse(Array.isArray(body) ? body : [body]);
  return places.map((place, i) => {
    const { time, interval, temperature_2m, wind_speed_10m, precipitation } = rows[i]!.current;
    // Precipitation is the sum over the interval, usually 15 minutes.
    return { ...place, temperatureC: temperature_2m, windKmh: wind_speed_10m, precipitationMmH: (precipitation * 3600) / interval, at: `${time}Z` };
  });
}

export const courseWeather = (eventId: string, places: readonly WeatherPlace[]) =>
  places.length === 0 ? Promise.resolve(null) : cached(`trailguard:weather:${eventId}`, CACHE_SECONDS, () => fetchWeather(places.slice(0, 30)));

/** Conditions where a runner is: the closest place we have weather for, corrected for the difference in height. */
export function weatherAt(weather: readonly PlaceWeather[] | null, at: { lat: number; lng: number; elevation: number }): Weather | null {
  if (!weather?.length) return null;
  // Ten metres along the ground count as one metre of height: on a mountain, height changes the weather faster.
  const apart = (w: PlaceWeather) => distance3d([w.lng, w.lat, 0], [at.lng, at.lat, 0]) / 10 + Math.abs(w.elevation - at.elevation);
  const near = weather.reduce((best, w) => (apart(w) < apart(best) ? w : best));
  return { temperatureC: near.temperatureC - (at.elevation - near.elevation) * LAPSE_C_PER_M, windKmh: near.windKmh, precipitationMmH: near.precipitationMmH };
}
