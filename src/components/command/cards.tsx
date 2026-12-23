import type { Course, Live } from "@/lib/race/command";
import { STATUS_LABEL } from "@/lib/race/labels";
import type { PlaceWeather } from "@/lib/risk/weather";
import { cn, formatKm, formatMetres, formatPace, plural } from "@/lib/utils";
import { marginText } from "./margin";

type Station = Course["stations"][number];

/** What someone wants to know about a runner without opening their page. */
export function RunnerCard({ runner, course, time }: { runner: Live["runners"][number]; course: Course; time: (iso: string) => string }) {
  const out = runner.status === "DNF" || runner.status === "FINISHED";
  const next = out ? undefined : course.stations.find((s) => s.distance > runner.distance + 1);
  const margin = next && runner.eta ? Math.round((Date.parse(next.cutoff) - Date.parse(runner.eta)) / 1000) : null;
  return (
    <div className="num">
      <p className="text-base leading-tight font-extrabold">{runner.name}</p>
      <p className={cn("text-muted", runner.silent !== null && "font-bold text-warn")}>{runner.bib}, {runner.silent === null ? STATUS_LABEL[runner.status].toLowerCase().replace("sos", "SOS") : `silent for ${runner.silent} min`}</p>
      <p className="mt-1.5"><strong>Km {formatKm(runner.distance)}</strong> at {formatMetres(runner.elevation)}{runner.pace && `, ${formatPace(runner.pace)} /km on the flat`}</p>
      {next && runner.eta && margin !== null && <p>{next.name} at <strong>{time(runner.eta)}</strong>, <span className={margin < 0 ? "font-bold text-warn" : undefined}>{marginText(margin)}</span></p>}
      {runner.seen && <p className="text-muted">{runner.heart ? `${runner.heart} bpm, b` : "B"}attery {runner.battery}%, heard at {time(runner.seen)}</p>}
    </div>
  );
}

export function StationCard({ station, live, weather, time }: { station: Station; live: Live; weather: PlaceWeather[] | undefined; time: (iso: string) => string }) {
  const count = live.checkins.find((c) => c.stationId === station.id);
  const racing = live.runners.filter((r) => r.status !== "DNF").length;
  const sky = weather?.find((w) => w.name === station.name);
  return (
    <div className="num">
      <p className="text-base leading-tight font-extrabold">{station.kind === "FINISH" ? `Finish, ${station.name}` : station.name}</p>
      <p>Km {formatKm(station.distance)} at {formatMetres(station.elevation)}, closes at <strong>{time(station.cutoff)}</strong></p>
      <p>{count ? `${plural(count.passed, "runner")} checked in, ${count.here} there now` : `Nobody has arrived yet, ${racing} on the way`}</p>
      {sky && <p className="text-muted">{Math.round(sky.temperatureC)}°C, wind {Math.round(sky.windKmh)} km/h, {sky.precipitationMmH > 0.1 ? `rain ${sky.precipitationMmH.toFixed(1)} mm/h` : "dry"}</p>}
    </div>
  );
}
