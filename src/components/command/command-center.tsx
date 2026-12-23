"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RaceClock } from "@/components/race/race-clock";
import { Input } from "@/components/ui/field";
import type { Course, Live } from "@/lib/race/command";
import { INCIDENT_LABEL, SAR_LABEL } from "@/lib/race/labels";
import { cn, formatKm, formatTime, plural } from "@/lib/utils";
import { SCENES, STORY } from "@/lib/demo/story";
import { courseAt } from "../map/map-style";
import { byUrgency, markOf, MARKS } from "../map/marks";
import type { Focus } from "../map/race-map";
import { RunnerCard, StationCard } from "./cards";
import { useIntercepts, useLive, useRefresh, useSimulation, useTrack, useWeather } from "./data";
import { outlookFor } from "./outlook";
import { RunnerPanel } from "./runner-panel";
import { minuteOf, SimulationBar } from "./simulation-bar";

const RaceMap = dynamic(() => import("../map/race-map"), { ssr: false, loading: () => <p role="status" className="grid h-full place-items-center text-muted">Drawing the mountain.</p> });
const Scrubber = dynamic(() => import("./scrubber").then((m) => m.Scrubber), { ssr: false, loading: () => <div className="h-44 bg-paper" /> });

export function CommandCenter(props: { course: Course; initial: Live; initialSeconds: number }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 2000 } } }));
  return <QueryClientProvider client={client}><Center {...props} /></QueryClientProvider>;
}

function Center({ course, initial, initialSeconds }: { course: Course; initial: Live; initialSeconds: number }) {
  const { event } = course;
  const router = useRouter();
  const { data: live, error, dataUpdatedAt } = useLive(event.id, initial);
  // By bib and not by id: a simulation starts the race over, and the same runner then has a new one.
  const [bib, setBib] = useState<string | null>(null);
  const [alertId, setAlertId] = useState<string | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [search, setSearch] = useState("");
  const refresh = useRefresh(event.id);

  const [following, setFollowing] = useState(true);
  const { simulation } = live;

  // The race was started over, so the stations and cut-offs on this page belong to the one before.
  useEffect(() => { if (live.start !== event.start) router.refresh(); }, [live.start, event.start, router]);

  const runner = live.runners.find((r) => r.bib === bib);
  const runnerId = runner?.id ?? null;
  const alert = live.alerts.find((a) => a.id === alertId && a.runnerId === runnerId);
  const { data: track } = useTrack(event.id, runner);
  const { data: intercepts, error: interceptError } = useIntercepts(event.id, alert, live.units);

  const go = useCallback((at: { lng: number | null; lat: number | null } | undefined, zoom?: number) => { if (at?.lng != null && at.lat != null) setFocus({ lng: at.lng, lat: at.lat, stamp: Date.now(), ...(zoom && { zoom }) }); }, []);
  const { runners, alerts } = live;
  // Picking a runner opens their most serious alert, because that is what one came for.
  const open = useCallback((now: Live, wanted: string) => {
    const who = now.runners.find((r) => r.bib === wanted);
    setBib(wanted);
    setAlertId(now.alerts.find((a) => a.runnerId === who?.id)?.id ?? null);
    return who;
  }, []);
  // Someone who looks around on their own is not pulled away by the next event of the story.
  const pick = useCallback((id: string) => { setFollowing(false); const who = runners.find((r) => r.id === id); if (who) open(live, who.bib); }, [open, live, runners]);
  // Far enough away to see the way ahead of them as well.
  const pickAndGo = (id: string) => { pick(id); go(runners.find((r) => r.id === id), 12.4); };

  const told = useRef(simulation ? minuteOf(simulation) : 0);
  const controls = useSimulation(event.id, !!simulation?.running, (now) => {
    if (!now.simulation) return;
    const minute = minuteOf(now.simulation);
    // Started over: the story is told from the beginning.
    if (minute < told.current) told.current = 0;
    const scene = SCENES.findLast((s) => s.minute > told.current && s.minute <= minute);
    told.current = minute;
    if (scene && following) go(open(now, scene.bib));
  });
  const { data: weather } = useWeather(event.id, simulation !== null);
  const outlook = useMemo(() => outlookFor(course, runner, track), [course, runner, track]);
  const mapRunners = useMemo(() => runners.map((r) => ({ id: r.id, name: r.name, bib: r.bib, distance: r.distance, lng: r.lng, lat: r.lat, mark: markOf(r) })), [runners]);
  const gaps = useMemo(() => live.gaps.filter((g) => !runnerId || g.runnerId === runnerId), [live.gaps, runnerId]);

  const time = useCallback((iso: string) => formatTime(new Date(iso), event.timeZone, new Date(event.start)), [event]);
  const runnerCard = useCallback((id: string) => { const r = runners.find((x) => x.id === id); return r && <RunnerCard runner={r} course={course} time={time} />; }, [runners, course, time]);
  const stationCard = useCallback(({ id }: { id: string }) => { const s = course.stations.find((x) => x.id === id); return s && <StationCard station={s} live={live} weather={weather} time={time} />; }, [course, live, weather, time]);
  const raceSeconds = simulation ? (Date.parse(simulation.clock) - Date.parse(live.start)) / 1000 : initialSeconds;
  const list = useMemo(() => { const words = search.trim().toLowerCase(); return [...runners].filter((r) => !words || r.name.toLowerCase().includes(words) || r.bib.toLowerCase().includes(words)).sort(byUrgency); }, [runners, search]);
  const waiting = alerts.filter((a) => a.status === "OPEN").length;

  return (
    <div className={cn("grid bg-paper lg:h-[calc(100dvh-3.8125rem)] lg:grid-rows-[auto_minmax(0,1fr)_auto]", runner ? "lg:grid-cols-[19rem_minmax(0,1fr)_22rem]" : "lg:grid-cols-[19rem_minmax(0,1fr)]")}>
      <div className="relative flex flex-col border-r lg:col-start-1 lg:row-span-3 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto max-lg:order-3">
        <header className="border-b p-4">
          <Link href={`/dashboard?race=${event.id}`} className="text-sm font-semibold text-course underline-offset-4 hover:underline">Race overview</Link>
          {event.isPublic && <Link href={`/live/${event.slug}`} target="_blank" className="ml-4 text-sm font-semibold text-course underline-offset-4 hover:underline">Public page</Link>}
          <h1 className="mt-1 text-2xl leading-tight font-black tracking-tight">{event.title}</h1>
          <p className="mt-1 flex items-baseline gap-2"><span className="text-sm text-muted">{initialSeconds >= 0 ? "Race time" : "Starts in"}</span><strong className="text-xl"><RaceClock key={simulation ? "simulated" : live.start} start={live.start} initialSeconds={raceSeconds} speed={simulation ? (simulation.running ? STORY.speed : 0) : 1} /></strong></p>
          {error && <p role="alert" className="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">{error.message} You see the race as it was at {time(new Date(dataUpdatedAt).toISOString())}.</p>}
        </header>

        <section aria-labelledby="open-alerts" className="border-b py-3">
          <h2 id="open-alerts" className="px-4 text-lg font-extrabold">{alerts.length === 0 ? "No open alerts" : waiting === 0 ? "Help is on its way" : `${plural(waiting, "alert")} to answer`}</h2>
          <ul className="mt-1">
            {alerts.map((a) => {
              const who = runners.find((r) => r.id === a.runnerId);
              return (
                <li key={a.id}>
                  <button type="button" aria-pressed={a.id === alertId} onClick={() => { if (!who) return; setFollowing(false); setBib(who.bib); setAlertId(a.id); go(a); }} className={cn("w-full border-l-4 border-transparent px-3 py-2 text-left hover:bg-ground", a.id === alertId && "border-ink bg-ground")}>
                    <span className="flex justify-between gap-2"><strong className={a.severity === "MEDIUM" ? "text-warn" : "text-danger"}>{INCIDENT_LABEL[a.type]}</strong><span className="num text-sm text-muted">{time(a.at)}</span></span>
                    <span className="block leading-snug">{who?.name}, km {formatKm(who?.distance ?? 0)}</span>
                    {a.unit && <span className="block text-sm font-semibold text-[#0d3866]">{a.unit} there at about {a.eta && time(a.eta)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {live.units.length > 0 && (
          <section aria-labelledby="units" className="border-b px-4 py-3">
            <h2 id="units" className="text-lg font-extrabold">Rescue units</h2>
            <ul className="mt-1">
              {live.units.map((u) => (
                <li key={u.id}><button type="button" onClick={() => go(u)} className="flex w-full items-baseline justify-between gap-2 py-1 text-left hover:underline"><span><strong>{u.callsign}</strong> <span className="text-sm text-muted">{SAR_LABEL[u.type]}, km {formatKm(u.distance)}</span></span><span className={cn("text-sm font-semibold", u.status === "AVAILABLE" ? "text-ok" : "text-[#0d3866]")}>{u.status === "AVAILABLE" ? "Free" : "Sent"}</span></button></li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="field" className="py-3">
          <div className="px-4"><h2 id="field" className="text-lg font-extrabold">{plural(runners.length, "runner")}</h2>
            <label className="mt-1.5 block"><span className="sr-only">Find a runner by name or bib</span><Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or bib" className="h-10" /></label></div>
          <ul className="mt-2">
            {list.map((r) => (
              <li key={r.id}>
                <button type="button" aria-pressed={r.id === runnerId} onClick={() => pickAndGo(r.id)} className={cn("flex w-full items-center gap-3 px-4 py-1.5 text-left hover:bg-ground", r.id === runnerId && "bg-ground font-bold")}>
                  <span className="grid w-5 shrink-0 place-items-center"><span className={cn("block", MARKS[markOf(r)].shape.replace("pulse", "").replace("size-5", "size-3.5"))} aria-hidden /></span>
                  <span className="min-w-0 flex-1 truncate">{r.name}<span className="sr-only">, {MARKS[markOf(r)].label}</span></span><span className="num text-sm text-muted">km {formatKm(r.distance)}</span>
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="px-4 py-2 text-muted">{runners.length ? "Nobody by that name or bib." : "Add runners under Race setup."}</li>}
          </ul>
        </section>
      </div>

      {event.isDemo && (
        <div className="min-w-0 max-lg:order-1 lg:col-start-2 lg:row-start-1">
          <SimulationBar simulation={simulation} controls={controls} runnerCount={runners.length} following={following} onFollow={setFollowing} onScene={(wanted) => go(open(live, wanted))} />
        </div>
      )}
      <div className="h-[56dvh] min-h-0 bg-ground max-lg:order-1 lg:col-start-2 lg:row-start-2 lg:h-auto">
        <RaceMap route={course.route} stations={course.stations} runners={mapRunners} units={live.units} gaps={gaps} track={runner ? track?.points : undefined} ways={intercepts?.options} ahead={outlook?.ahead ?? null}
          selected={runnerId} onSelect={pick} scrub={scrub} focus={focus} runnerCard={runnerCard} stationCard={stationCard} />
      </div>
      {runner && (
        <div className="relative border-l max-lg:order-2 lg:col-start-3 lg:row-span-3 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto">
          <RunnerPanel course={course} live={live} runner={runner} track={track} outlook={outlook} alert={alert} intercepts={intercepts} interceptError={interceptError?.message ?? null} onAlert={setAlertId} onClose={() => { setBib(null); setAlertId(null); }} onChanged={refresh} />
        </div>
      )}
      <div className="relative min-w-0 border-t max-lg:order-1 lg:col-start-2 lg:row-start-3">
        <Scrubber course={course} live={live} selected={runnerId} probably={outlook?.ahead.probably ?? null} onScrub={setScrub} onGo={(m) => go(courseAt(course.route.vertices, m))} />
      </div>
    </div>
  );
}
