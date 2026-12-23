"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { RaceClock } from "@/components/race/race-clock";
import { Input } from "@/components/ui/field";
import type { Course, Live } from "@/lib/race/command";
import { INCIDENT_LABEL, SAR_LABEL } from "@/lib/race/labels";
import { cn, formatKm, formatTime, plural } from "@/lib/utils";
import { useIntercepts, useLive, useRefresh, useTrack } from "./data";
import { courseAt } from "./map-style";
import { byUrgency, markOf, MARKS } from "./marks";
import type { Focus } from "./race-map";
import { RunnerPanel } from "./runner-panel";

const RaceMap = dynamic(() => import("./race-map"), { ssr: false, loading: () => <p role="status" className="grid h-full place-items-center text-muted">Drawing the mountain.</p> });
const Scrubber = dynamic(() => import("./scrubber").then((m) => m.Scrubber), { ssr: false, loading: () => <div className="h-44 bg-paper" /> });
const NONE: never[] = [];

export function CommandCenter(props: { course: Course; initial: Live; initialSeconds: number }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 2000 } } }));
  return <QueryClientProvider client={client}><Center {...props} /></QueryClientProvider>;
}

function Center({ course, initial, initialSeconds }: { course: Course; initial: Live; initialSeconds: number }) {
  const { event } = course;
  const { data: live, error, dataUpdatedAt } = useLive(event.id, initial);
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [alertId, setAlertId] = useState<string | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [search, setSearch] = useState("");
  const refresh = useRefresh(event.id);

  const runner = live.runners.find((r) => r.id === runnerId);
  const alert = live.alerts.find((a) => a.id === alertId && a.runnerId === runnerId);
  const { data: track } = useTrack(event.id, runner);
  const { data: intercepts, error: interceptError } = useIntercepts(event.id, alert, live.units);

  const go = useCallback((at: { lng: number | null; lat: number | null } | undefined) => { if (at?.lng != null && at.lat != null) setFocus({ lng: at.lng, lat: at.lat, stamp: Date.now() }); }, []);
  const { runners, alerts } = live;
  // Picking a runner opens their most serious alert, because that is what one came for.
  const pick = useCallback((id: string) => { setRunnerId(id); setAlertId(alerts.find((a) => a.runnerId === id)?.id ?? null); }, [alerts]);
  const pickAndGo = (id: string) => { pick(id); go(runners.find((r) => r.id === id)); };

  const time = (iso: string) => formatTime(new Date(iso), event.timeZone, new Date(event.start));
  const list = useMemo(() => { const words = search.trim().toLowerCase(); return [...runners].filter((r) => !words || r.name.toLowerCase().includes(words) || r.bib.toLowerCase().includes(words)).sort(byUrgency); }, [runners, search]);
  const waiting = alerts.filter((a) => a.status === "OPEN").length;

  return (
    <div className={cn("grid bg-paper lg:h-[calc(100dvh-3.8125rem)] lg:grid-rows-[minmax(0,1fr)_auto]", runner ? "lg:grid-cols-[19rem_minmax(0,1fr)_22rem]" : "lg:grid-cols-[19rem_minmax(0,1fr)]")}>
      <div className="relative flex flex-col border-r lg:row-span-2 lg:min-h-0 lg:overflow-y-auto max-lg:order-3">
        <header className="border-b p-4">
          <Link href={`/dashboard?race=${event.id}`} className="text-sm font-semibold text-course underline-offset-4 hover:underline">Race overview</Link>
          <h1 className="mt-1 text-2xl leading-tight font-black tracking-tight">{event.title}</h1>
          <p className="mt-1 flex items-baseline gap-2"><span className="text-sm text-muted">{initialSeconds >= 0 ? "Race time" : "Starts in"}</span><strong className="text-xl"><RaceClock start={event.start} initialSeconds={initialSeconds} /></strong></p>
          {error && <p role="alert" className="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">{error.message} You see the race as it was at {time(new Date(dataUpdatedAt).toISOString())}.</p>}
        </header>

        <section aria-labelledby="open-alerts" className="border-b py-3">
          <h2 id="open-alerts" className="px-4 text-lg font-extrabold">{alerts.length === 0 ? "No open alerts" : waiting === 0 ? "Help is on its way" : `${plural(waiting, "alert")} to answer`}</h2>
          <ul className="mt-1">
            {alerts.map((a) => {
              const who = runners.find((r) => r.id === a.runnerId);
              return (
                <li key={a.id}>
                  <button type="button" aria-pressed={a.id === alertId} onClick={() => { setRunnerId(a.runnerId); setAlertId(a.id); go(a); }} className={cn("w-full border-l-4 border-transparent px-3 py-2 text-left hover:bg-ground", a.id === alertId && "border-ink bg-ground")}>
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

      <div className="h-[56dvh] min-h-0 bg-ground max-lg:order-1 lg:h-auto">
        <RaceMap course={course} live={live} track={track} selected={runnerId} onSelect={pick} intercepts={intercepts?.options ?? NONE} scrub={scrub} focus={focus} />
      </div>
      {runner && (
        <div className="relative border-l max-lg:order-2 lg:col-start-3 lg:row-span-2 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto">
          <RunnerPanel course={course} live={live} runner={runner} track={track} alert={alert} intercepts={intercepts} interceptError={interceptError?.message ?? null} onAlert={setAlertId} onClose={() => { setRunnerId(null); setAlertId(null); }} onChanged={refresh} />
        </div>
      )}
      <div className="relative min-w-0 border-t max-lg:order-1 lg:col-start-2">
        <Scrubber course={course} live={live} selected={runnerId} onScrub={setScrub} onGo={(m) => go(courseAt(course.route.vertices, m))} />
      </div>
    </div>
  );
}
