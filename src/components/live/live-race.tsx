"use client";

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Logo } from "@/components/logo";
import { CourseProfile } from "@/components/course/course-profile";
import { RaceClock } from "@/components/race/race-clock";
import { Input } from "@/components/ui/field";
import type { PublicLive, PublicRace } from "@/lib/race/public";
import { cn, formatClock, formatKm, formatMetres, formatTime, plural } from "@/lib/utils";
import { courseAt } from "../map/map-style";
import type { Focus } from "../map/race-map";
import { STATUS, whereabouts } from "./whereabouts";
import { RunnerStory } from "./runner-story";

const RaceMap = dynamic(() => import("../map/race-map"), { ssr: false, loading: () => <p role="status" className="grid h-full place-items-center text-muted">Drawing the mountain.</p> });
type Runner = PublicLive["runners"][number];
const BOARDS = { all: "Overall", F: "Women", M: "Men" } as const;
/** How many places are listed before someone asks for all of them. */
const SHORT = 10;

export function LiveRace(props: { race: PublicRace; initial: PublicLive; initialSeconds: number; initialBib: string | null }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  return <QueryClientProvider client={client}><Live {...props} /></QueryClientProvider>;
}

function Live({ race, initial, initialSeconds, initialBib }: { race: PublicRace; initial: PublicLive; initialSeconds: number; initialBib: string | null }) {
  const router = useRouter();
  const { data: live, error, dataUpdatedAt } = useQuery({
    queryKey: ["live", race.slug], initialData: initial, refetchInterval: initial.over ? false : initial.clock ? 5000 : 10_000,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/live/${race.slug}`, { signal });
      const body = (await response.json().catch(() => null)) as { data?: PublicLive } | null;
      if (!response.ok || !body?.data) throw new Error("No connection to the race.");
      return body.data;
    },
  });
  const { runners } = live;
  const [bib, setBib] = useState(() => initial.runners.find((r) => r.bib.toLowerCase() === initialBib?.toLowerCase())?.bib ?? null);
  const [board, setBoard] = useState<keyof typeof BOARDS>("all");
  const [search, setSearch] = useState("");
  const [everyone, setEveryone] = useState(false);
  const [focus, setFocus] = useState<Focus | null>(null);

  // The example race was started over: other stations, other times.
  useEffect(() => { if (live.start !== race.start) router.refresh(); }, [live.start, race.start, router]);

  const runner = runners.find((r) => r.bib === bib);
  const time = useCallback((iso: string) => formatTime(new Date(iso), race.timeZone, new Date(race.start)), [race]);
  const choose = useCallback((wanted: string | null) => {
    setBib(wanted);
    // The address always leads back to what is on the screen, so it can be sent to the rest of the family.
    window.history.replaceState(null, "", wanted ? `?bib=${encodeURIComponent(wanted)}` : window.location.pathname);
    const who = runners.find((r) => r.bib === wanted);
    if (who) setFocus({ ...courseAt(race.vertices, who.distance), stamp: Date.now(), zoom: 12.4 });
  }, [race.vertices, runners]);

  const words = search.trim().toLowerCase();
  const found = runners.filter((r) => (words ? r.name.toLowerCase().includes(words) || r.bib.toLowerCase().includes(words) : board === "all" || r.gender === board));
  const listed = words || everyone ? found : found.slice(0, SHORT);

  const onMap = useMemo(() => runners.filter((r) => r.seen).map((r) => ({ id: r.bib, name: r.name, bib: r.bib, distance: r.distance, ...courseAt(race.vertices, r.distance), mark: r.status === "DNF" ? ("stopped" as const) : ("ok" as const) })), [runners, race.vertices]);
  const runnerCard = useCallback((id: string) => { const r = runners.find((x) => x.bib === id); return r && <div className="num"><p className="text-base leading-tight font-extrabold">{r.name}</p><p className="text-muted">{r.bib}{r.place && `, place ${r.place}`}</p><p className="mt-1">Km {formatKm(r.distance)}, {STATUS[r.status].toLowerCase()}</p></div>; }, [runners]);
  const stationCard = useCallback(({ id }: { id: string }) => {
    const s = race.stations.find((x) => x.id === id);
    const passed = runners.filter((r) => r.visits.some((v) => v.stationId === id)).length;
    return s && <div className="num"><p className="text-base leading-tight font-extrabold">{s.kind === "FINISH" ? `Finish, ${s.name}` : s.name}</p><p>Km {formatKm(s.distance)} at {formatMetres(s.elevation)}, closes at {time(s.cutoff)}</p><p>{passed ? `${plural(passed, "runner")} came through` : "Nobody has arrived yet"}</p></div>;
  }, [race, runners, time]);
  const route = useMemo(() => ({ vertices: race.vertices, profile: race.profile, total: race.total, attribution: race.attribution }), [race]);
  const seconds = live.clock ? (Date.parse(live.clock) - Date.parse(live.start)) / 1000 : initialSeconds;
  const racing = runners.filter((r) => r.status === "RACING" || r.status === "AT_AID_STATION").length;

  return (
    <>
      <header className="border-b bg-paper"><div className="mx-auto flex h-15 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8"><Logo /><span className="text-sm font-semibold text-muted">Live race page</span></div></header>
      <main className="mx-auto max-w-7xl px-5 pt-7 pb-16 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
          <div>
            <h1 className="text-4xl font-black tracking-tight sm:text-5xl">{race.title}</h1>
            <p className="mt-1.5 text-lg text-muted">{race.location}. {formatKm(race.total)} km with {formatMetres(race.gain)} of climbing. {seconds < 0 ? `Starts at ${time(race.start)}.` : live.over ? "The race is over." : `${racing} of ${plural(runners.length, "runner")} on the course.`}</p>
          </div>
          {!live.over && <p className="sm:text-right"><span className="block text-sm font-semibold text-muted">{seconds >= 0 ? "Race time" : "Starts in"}</span><span className="text-4xl font-black sm:text-5xl"><RaceClock key={live.clock ? "simulated" : live.start} start={live.start} initialSeconds={seconds} speed={live.clock ? 0 : 1} /></span></p>}
        </div>
        {live.clock && <p className="mt-4 rounded-md bg-course-soft px-3.5 py-2.5 text-course-dark">You are watching a simulation. Its hours pass in minutes.</p>}
        {error && <p role="alert" className="mt-4 rounded-md bg-danger-soft px-3.5 py-2.5 font-semibold text-danger">{error.message} You see the race as it was at {time(new Date(dataUpdatedAt).toISOString())}.</p>}

        <div className="mt-7 grid gap-x-8 gap-y-8 lg:grid-cols-[23rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            {runner && <RunnerStory key={runner.bib} race={race} runner={runner} total={runners.length} clock={live.clock} time={time} onClose={() => choose(null)} />}
            <section aria-labelledby="board-title">
              <h2 id="board-title" className="text-2xl font-extrabold tracking-tight">Leaderboard</h2>
              <label className="mt-3 block"><span className="font-medium">Find a runner</span><Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or bib number" className="mt-1.5" /></label>
              {!words && (
                <div role="group" aria-label="Which runners" className="mt-3 flex rounded-md border bg-paper p-1">
                  {(Object.keys(BOARDS) as (keyof typeof BOARDS)[]).map((k) => <button key={k} type="button" aria-pressed={board === k} onClick={() => setBoard(k)} className={cn("flex-1 rounded-sm py-1.5 font-semibold", board === k ? "bg-course text-white" : "hover:bg-ground")}>{BOARDS[k]}</button>)}
                </div>
              )}
              <ol className="mt-3 divide-y border-y bg-paper">
                {listed.map((r) => <li key={r.bib}><Row runner={r} place={board === "all" || words ? r.place : r.genderPlace} on={r.bib === bib} start={live.start} onChoose={() => choose(r.bib)} /></li>)}
                {listed.length === 0 && <li className="px-3 py-3 text-muted">{words ? "Nobody by that name or bib number." : "No runners yet."}</li>}
              </ol>
              {!words && found.length > SHORT && <button type="button" onClick={() => setEveryone(!everyone)} className="mt-2 font-semibold text-course underline underline-offset-4">{everyone ? `Show the first ${SHORT}` : `Show all ${found.length}`}</button>}
            </section>
          </div>

          <div className="min-w-0 space-y-8 max-lg:order-first">
            <div className="h-[52dvh] min-h-80 overflow-hidden rounded-md border bg-ground lg:h-[34rem]">
              <RaceMap route={route} stations={race.stations} runners={onMap} selected={bib} onSelect={choose} focus={focus} runnerCard={runnerCard} stationCard={stationCard} />
            </div>
            <div className="rounded-md border bg-paper py-4 max-lg:hidden"><CourseProfile showStates={false} profile={race.profile} stations={race.stations} selected={bib} onSelect={choose} className="h-40 sm:h-44" runners={onMap.map((r) => ({ bib: r.bib, name: r.name, distance: r.distance, state: r.mark === "stopped" ? "stopped" : "ok" }))} /></div>
            <section aria-labelledby="feed-title" className="max-lg:hidden"><Feed race={race} live={live} time={time} onChoose={choose} /></section>
          </div>
        </div>
        <section aria-labelledby="feed-title-small" className="mt-10 lg:hidden"><Feed small race={race} live={live} time={time} onChoose={choose} /></section>
      </main>
      <footer className="border-t"><p className="mx-auto max-w-7xl px-5 py-6 text-sm text-muted sm:px-8">Places are counted by distance along the trail. A runner in a valley without signal stays where they were last heard, sometimes for half an hour. If you are worried about someone, call the organizer: race control knows more than this page shows. {race.attribution}</p></footer>
    </>
  );
}

function Row({ runner: r, place, on, start, onChoose }: { runner: Runner; place: number | null; on: boolean; start: string; onChoose: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onChoose} className={cn("num flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-ground", on && "bg-course-soft")}>
      <span className="w-7 shrink-0 text-right text-lg font-extrabold">{place ?? ""}</span>
      <span className="min-w-0 flex-1"><span className="block truncate leading-tight font-bold">{r.name}</span><span className="text-sm text-muted">{[r.bib, r.nationality].filter(Boolean).join(", ")}</span></span>
      <span className="shrink-0 text-right">{r.finishedAt ? <strong>{formatClock((Date.parse(r.finishedAt) - Date.parse(start)) / 1000)} h</strong> : <strong>{formatKm(r.distance)} km</strong>}{r.status !== "RACING" && <span className="block text-sm text-muted">{STATUS[r.status]}</span>}</span>
    </button>
  );
}

function Feed({ race, live, time, onChoose, small }: { race: PublicRace; live: PublicLive; time: (iso: string) => string; onChoose: (bib: string) => void; small?: boolean }) {
  return (
    <>
      <h2 id={small ? "feed-title-small" : "feed-title"} className="text-2xl font-extrabold tracking-tight">Latest check-ins</h2>
      {live.feed.length === 0 ? <p className="mt-2 text-muted">Nobody has reached a station yet.</p> : (
        <ul className="mt-3 divide-y border-y">
          {live.feed.map((c) => {
            const [who, where] = [live.runners.find((r) => r.id === c.runnerId), race.stations.find((s) => s.id === c.stationId)];
            return who && where && <li key={`${c.runnerId}${c.stationId}`} className="num flex justify-between gap-4 py-2"><span><button type="button" onClick={() => onChoose(who.bib)} className="font-bold underline-offset-4 hover:underline">{who.name}</button> {whereabouts(where)}</span><time dateTime={c.at} className="shrink-0 text-muted">{time(c.at)}</time></li>;
          })}
        </ul>
      )}
    </>
  );
}
