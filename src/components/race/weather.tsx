import { stormyWeather } from "@/lib/demo/story";
import { windChill } from "@/lib/risk/hypothermia";
import { courseWeather, type WeatherPlace } from "@/lib/risk/weather";
import { formatMetres, formatTime } from "@/lib/utils";

/** The same numbers the hypothermia rules use. Loaded on its own, so a slow weather service does not hold up the race. */
export async function CourseWeather({ eventId, places, timeZone, clock }: { eventId: string; places: WeatherPlace[]; timeZone: string; clock: Date | null }) {
  const all = clock ? stormyWeather(places, clock) : await courseWeather(eventId, places);
  // A camp that serves on the way out and back is one place.
  const weather = all?.filter((w, i) => all.findIndex((o) => o.elevation === w.elevation && Math.abs(o.lat - w.lat) < 0.001) === i).sort((a, b) => b.elevation - a.elevation);
  if (!weather?.length) return <p className="mt-4 text-muted">The weather service is not answering. Positions are still checked, only without the cold.</p>;
  return (
    <>
      <ul className="mt-4 divide-y border-y">
        {weather.map((w) => {
          const felt = Math.round(windChill(w));
          return (
            <li key={w.name} className="flex justify-between gap-4 py-3">
              <div><p className="font-bold">{w.name.replace(/, (outbound|return)$/, "")}</p><p className="text-sm text-muted">{formatMetres(w.elevation)}, wind {Math.round(w.windKmh)} km/h{w.precipitationMmH > 0.1 ? `, rain ${w.precipitationMmH.toFixed(1)} mm/h` : ", dry"}</p></div>
              <p className="num shrink-0 text-right"><span className="text-xl font-extrabold">{Math.round(w.temperatureC)}°C</span>{felt < Math.round(w.temperatureC) && <span className="block text-sm text-muted">feels like {felt}°C</span>}</p>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-sm text-muted">At {formatTime(new Date(weather[0]!.at), timeZone)}, {clock ? "invented for the simulation." : <>by <a href="https://open-meteo.com/" className="underline underline-offset-4">Open-Meteo</a>.</>}</p>
    </>
  );
}
export const WeatherLoading = () => <p className="mt-4 text-muted" role="status">Asking for the weather on the course.</p>;
