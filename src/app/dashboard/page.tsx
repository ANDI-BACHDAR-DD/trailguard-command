import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { AutoRefresh } from "@/components/race/auto-refresh";
import { FieldBoard } from "@/components/race/field-board";
import { PositionCheck } from "@/components/race/position-check";
import { RaceClock } from "@/components/race/race-clock";
import { RaceSwitcher } from "@/components/race/race-switcher";
import { CourseWeather, WeatherLoading } from "@/components/race/weather";
import { ActButton } from "@/components/setup/act-button";
import { BeaconButton } from "@/components/setup/key-buttons";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { requireMember } from "@/lib/auth";
import { CUTOFF_LABEL, INCIDENT_LABEL, runnerState, SAR_LABEL, STATUS_LABEL } from "@/lib/race/labels";
import { loadOverview, weatherPlaces, type Overview } from "@/lib/race/overview";
import { silentMinutes } from "@/lib/race/silence";
import { cn, formatClock, formatKm, formatMetres, formatPace, formatTime, plural } from "@/lib/utils";
import { loadExample } from "./actions";
import { LOST_BIB } from "@/lib/demo/data";
import { closeAlert } from "./races/actions";

export const metadata: Metadata = { title: "Race control" };

export default async function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  const { user } = await requireMember();
  const { race: wanted } = await searchParams;
  const id = z.uuid().safeParse(wanted);
  // A link to a race that is gone leads to the latest one instead of nowhere.
  const race = (id.success ? await loadOverview(user.id, id.data) : null) ?? (await loadOverview(user.id));
  return race ? <Race {...race} /> : <NoRace />;
}

const NoRace = () => (
  <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
    <h1 className="text-4xl font-extrabold tracking-tight">You have no race yet</h1>
    <p className="mt-3 max-w-[60ch] text-lg text-muted">Load the Rinjani 100K to see race control at work: a real mountain course, six aid stations with cut-offs, and 25 invented runners seven hours in.</p>
    <div className="mt-6 flex flex-wrap items-center gap-4">
      <form action={loadExample}><SubmitButton pendingText="Building the race">Load the Rinjani 100K</SubmitButton></form>
      <Button asChild variant="outline"><Link href="/dashboard/races/new">Set up your own race</Link></Button>
    </div>
  </div>
);

async function Race({ races, event, route, stations, runners, units, alerts, gaps, points }: Overview) {
  // A simulated race has a clock of its own.
  const now = event.simClock ?? new Date();
  const elapsed = (now.getTime() - event.startTime.getTime()) / 1000;
  const time = (d: Date) => formatTime(d, event.timeZone, event.startTime);
  const running = runners.filter((r) => !["DNF", "FINISHED"].includes(r.status));
  const late = running.filter((r) => r.cutoff !== "ON_TRACK").length;
  const withdrew = runners.filter((r) => r.status === "DNF").length;
  const active = alerts.filter((a) => a.status !== "RESOLVED").length;
  const silent = silentMinutes(runners);
  const quiet = running.filter((r) => silent.has(r.id));
  const urgent = running.filter((r) => ["SOS_EMERGENCY", "HYPOTHERMIA_RISK", "OFF_COURSE", "STATIONARY_DANGER"].includes(r.status));
  const latest = runners.reduce<Date | null>((d, r) => (r.seen && (!d || r.seen > d) ? r.seen : d), null);
  const started = elapsed >= 0;
  // The runner of the example race who starts out of contact. Always the same one, so the link stays with its text.
  const beacon = event.isDemo && !event.simClock ? (running.find((r) => r.bib === LOST_BIB) ?? quiet[0] ?? running[0]) : undefined;
  const aid = stations.filter((s) => s.kind === "AID_STATION").length;

  return (
    <>
      <AutoRefresh seconds={15} />
      {event.simClock && <p className="bg-course-soft px-5 py-2.5 text-center text-course-dark">This race is being simulated. <Link href={`/dashboard/command/${event.id}`} className="font-bold underline underline-offset-4">Follow it in the command center</Link></p>}
      <div className="mx-auto max-w-7xl px-5 pt-6 pb-6 sm:px-8">
        <nav aria-label="Races" className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-semibold">
          {races.length > 1 && <RaceSwitcher races={races} current={event.id} />}
          <Button asChild size="sm"><Link href={`/dashboard/command/${event.id}`}>Open the 3D command center</Link></Button>
          <Link href={`/dashboard/races/${event.id}`} className="text-course underline-offset-4 hover:underline">Race setup</Link>
          {event.isPublic && <Link href={`/live/${event.slug}`} className="text-course underline-offset-4 hover:underline">Public live page</Link>}
          <Link href="/dashboard/races/new" className="text-course underline-offset-4 hover:underline">New race from GPX</Link>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
          <div>
            <h1 className="text-4xl font-black tracking-tight sm:text-5xl">{event.title}</h1>
            <p className="mt-1.5 text-lg text-muted">{event.location}. {formatKm(route.totalDistanceM)} km with {formatMetres(route.elevationGainM)} of climbing, started at {time(event.startTime)}.</p>
          </div>
          <p className="sm:text-right"><span className="block text-sm font-semibold text-muted">{started ? "Race time" : "Starts in"}</span><span className="text-4xl font-black sm:text-5xl"><RaceClock start={event.startTime.toISOString()} initialSeconds={elapsed} speed={event.simClock ? 0 : 1} key={event.simClock?.getTime() ?? 0} /></span></p>
        </div>
        {runners.length > 0 && started && (
          <p className="mt-5 max-w-[85ch] text-lg">
            <strong>{running.length} of {runners.length}</strong> runners are on the course{withdrew > 0 && <> and {withdrew} withdrew</>}.{" "}
            {urgent.length > 0 && <><a href="#alerts" className="font-bold text-danger underline underline-offset-4">{urgent.length === 1 ? `${urgent[0]!.name} may need help` : `${urgent.length} runners may need help`}</a>. </>}
            {late > 0 ? <strong className="text-warn">{plural(late, "runner")} may not reach the next station in time. </strong> : "Everyone is on schedule for the next station. "}
            {quiet.length > 0 && <strong className="text-warn">{quiet.length === 1 ? `${quiet[0]!.name} has` : `${quiet.length} runners have`} been out of contact for {quiet.length === 1 ? "" : "up to "}{Math.max(...quiet.map((r) => silent.get(r.id)!))} min. </strong>}
            {latest && <span className="text-muted">Latest signal at {time(latest)}.</span>}
          </p>
        )}
      </div>

      <FieldBoard profile={route.elevationProfile} stations={stations.map(({ sequence, name, distance, kind }) => ({ sequence, name, distance, kind }))}
        gaps={gaps.map(({ bib, from, to }) => ({ bib, from, to }))}
        runners={runners.map((r) => ({
          bib: r.bib, name: r.name, gender: r.gender, nationality: r.nationality, distance: r.distance, elevation: r.elevation, battery: r.battery, state: runnerState(r, silent.has(r.id)), status: STATUS_LABEL[r.status],
          urgent: urgent.includes(r), silent: silent.has(r.id) ? `${silent.get(r.id)} min silent` : "", eta: r.eta && !["DNF", "FINISHED"].includes(r.status) ? time(r.eta) : "",
          cutoff: r.status === "DNF" || r.status === "FINISHED" || !r.seen ? "" : CUTOFF_LABEL[r.cutoff], pace: r.pace ? `${formatPace(r.pace)} /km` : "", seen: r.seen ? time(r.seen) : "",
        }))} />

      <div className="mx-auto grid max-w-7xl gap-x-12 gap-y-12 px-5 pt-14 sm:px-8 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-12">
          <section aria-labelledby="stations-title">
            <h2 id="stations-title" className="text-2xl font-extrabold tracking-tight">{aid ? `${plural(aid, "aid station")} and the finish` : "The finish"}</h2>
            <ol className="mt-4 divide-y border-y">
              {stations.map((s) => (
                <li key={s.id} className="flex gap-4 py-3.5">
                  <span className={cn("grid size-9 shrink-0 place-items-center rounded-full border-[3px] border-course font-extrabold text-course", s.kind === "FINISH" && "outline-2 outline-offset-2 outline-course")} aria-hidden>{s.kind === "FINISH" ? "" : s.sequence}</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-lg leading-snug font-bold">{s.kind === "FINISH" && s.name !== "Finish" ? `Finish, ${s.name}` : s.name}</h3>
                    <p className="text-muted">Km {formatKm(s.distance)} at {formatMetres(s.elevation)}. Closes at <time dateTime={s.cutoff.toISOString()} className="font-semibold text-ink">{time(s.cutoff)}</time>, race time {formatClock((s.cutoff.getTime() - event.startTime.getTime()) / 1000)}.</p>
                    {s.gear && <p className="mt-0.5 text-sm text-muted">{s.gear}</p>}
                  </div>
                  <p className="num shrink-0 text-right"><span className="block text-xl font-extrabold">{s.passed}</span><span className="text-sm text-muted">of {runners.length} in</span></p>
                </li>
              ))}
            </ol>
          </section>
          <section aria-labelledby="weather-title">
            <h2 id="weather-title" className="text-2xl font-extrabold tracking-tight">Weather on the course</h2>
            <Suspense fallback={<WeatherLoading />}><CourseWeather eventId={event.id} places={weatherPlaces({ route, stations })} timeZone={event.timeZone} clock={event.simClock} /></Suspense>
          </section>
        </div>

        <div className="space-y-12 max-lg:order-first">
          <section id="alerts" aria-labelledby="alerts-title" className="scroll-mt-6">
            <h2 id="alerts-title" className="text-2xl font-extrabold tracking-tight">{active === 0 ? "No open alerts" : plural(active, "open alert")}</h2>
            <ul className="mt-4 divide-y border-y">
              {alerts.map((a) => {
                const open = a.status !== "RESOLVED";
                return (
                  <li key={a.id} className="py-3.5">
                    <p className="flex flex-wrap justify-between gap-x-4"><span className={cn("font-bold", open ? (a.severity === "MEDIUM" ? "text-warn" : "text-danger") : "text-muted")}>{INCIDENT_LABEL[a.type]}</span><span className="text-sm text-muted">{open ? "Open since" : "Closed, from"} <time dateTime={a.createdAt.toISOString()}>{time(a.createdAt)}</time></span></p>
                    <p>{a.name}, {a.bib}. {a.description}</p>
                    {a.unit && <p className="text-sm text-muted">Handled by {a.unit}</p>}
                    {open && <div className="mt-2"><ActButton action={closeAlert.bind(null, a.id)} confirm={{ title: `Close the alert for ${a.name}?`, description: "Do this when the runner is safe or the matter is settled. The same alert stays quiet for 30 minutes, except an SOS.", action: "Close alert" }}>Close alert</ActButton></div>}
                  </li>
                );
              })}
            </ul>
          </section>
          {units.length > 0 && <section aria-labelledby="units-title">
            <h2 id="units-title" className="text-2xl font-extrabold tracking-tight">Rescue units</h2>
            <ul className="mt-4 divide-y border-y">
              {units.map((u) => (
                <li key={u.id} className="flex justify-between gap-4 py-3.5">
                  <div><p className="font-bold">{u.callsign}</p><p className="text-muted">{SAR_LABEL[u.type]} at km {formatKm(u.distance)}</p></div>
                  <p className={cn("font-semibold", u.status === "AVAILABLE" ? "text-ok" : "text-warn")}>{u.status === "AVAILABLE" ? "Available" : "Dispatched"}</p>
                </li>
              ))}
            </ul>
          </section>}
        </div>
      </div>

      <div className="mx-auto grid max-w-7xl gap-x-12 gap-y-12 px-5 pt-14 sm:px-8 lg:grid-cols-[3fr_2fr]">
        <section aria-labelledby="gaps-title">
          <h2 id="gaps-title" className="text-2xl font-extrabold tracking-tight">Reconstructed tracks</h2>
          <p className="mt-1.5 max-w-[65ch] text-muted">When a runner comes back from more than three minutes without signal, their way through is worked out along the trail, slower uphill than down.</p>
          {gaps.length === 0 ? <p className="mt-4 text-muted">No dead zones so far.</p> : (
            <ul className="mt-4 divide-y border-y">
              {gaps.map((g) => (
                <li key={g.id} className="flex justify-between gap-4 py-3.5">
                  <div><p className="font-bold">{g.name}</p><p className="text-muted">Km {formatKm(g.from)} to {formatKm(g.to)}, {Math.round((g.end.getTime() - g.start.getTime()) / 60_000)} min without signal until {time(g.end)}, {formatMetres(g.gain)} climbed</p></div>
                  <p className="num shrink-0 text-right"><span className="block text-xl font-extrabold">{Math.round(g.confidence * 100)}%</span><span className="text-sm text-muted">confidence</span></p>
                </li>
              ))}
            </ul>
          )}
        </section>
        {beacon && (
          <section aria-labelledby="beacon-title">
            <h2 id="beacon-title" className="text-2xl font-extrabold tracking-tight">{silent.has(beacon.id) ? `Bring ${beacon.name.split(" ")[0]} back` : "Try a beacon"}</h2>
            <p className="mt-1.5 mb-4 max-w-[52ch] text-muted">
              {silent.has(beacon.id) ? `${beacon.name} has been in a dead zone near km ${formatKm(beacon.distance)} for ${silent.get(beacon.id)} min. ` : `The page ${beacon.name} would carry on a phone. `}
              Open the beacon, start the practice walk, and watch the first signal arrive here{silent.has(beacon.id) && " with the missing track filled in"}.
            </p>
            <BeaconButton key={beacon.id} runnerId={beacon.id} variant="default" label="Get the beacon link" />
          </section>
        )}
      </div>

      <section aria-labelledby="check-title" className="mx-auto max-w-7xl px-5 pt-14 sm:px-8">
        <h2 id="check-title" className="text-2xl font-extrabold tracking-tight">Check a GPS position</h2>
        <p className="mt-1.5 mb-5 max-w-[65ch] text-muted">Matches one position to the course in PostGIS, the way every signal from a runner is measured.</p>
        <PositionCheck eventId={event.id} />
      </section>

      <footer className="mx-auto mt-16 max-w-7xl border-t px-5 py-6 text-sm text-muted sm:px-8">
        <p>{plural(points.recorded, "recorded GPS point")} and {plural(points.guessed, "reconstructed one")}. Times are local to the race.{route.attribution && ` ${route.attribution}`}{event.isDemo && " The course is a demonstration, not a guide for hiking."}</p>
      </footer>
    </>
  );
}
