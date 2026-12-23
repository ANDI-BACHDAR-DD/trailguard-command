import type { Metadata } from "next";
import { FieldBoard } from "@/components/race/field-board";
import { PositionCheck } from "@/components/race/position-check";
import { RaceClock } from "@/components/race/race-clock";
import { SubmitButton } from "@/components/ui/submit-button";
import { requireMember } from "@/lib/auth";
import { CUTOFF_LABEL, INCIDENT_LABEL, runnerState, SAR_LABEL, STATUS_LABEL } from "@/lib/race/labels";
import { loadOverview, type Overview } from "@/lib/race/overview";
import { cn, formatClock, formatKm, formatMetres, formatPace, formatTime, plural } from "@/lib/utils";
import { loadExample } from "./actions";

export const metadata: Metadata = { title: "Race control" };

export default async function DashboardPage() {
  const { user } = await requireMember();
  const race = await loadOverview(user.id);
  return race ? <Race {...race} /> : <NoRace />;
}

const NoRace = () => (
  <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
    <h1 className="text-4xl font-extrabold tracking-tight">You have no race yet</h1>
    <p className="mt-3 max-w-[60ch] text-lg text-muted">Load the Rinjani 100K to see race control at work: a real mountain course, six aid stations with cut-offs, and 25 invented runners seven hours in.</p>
    <form action={loadExample} className="mt-6"><SubmitButton pendingText="Building the race">Load the Rinjani 100K</SubmitButton></form>
  </div>
);

async function Race({ event, route, stations, runners, units, alerts, points }: Overview) {
  const now = new Date();
  const elapsed = (now.getTime() - event.startTime.getTime()) / 1000;
  const time = (d: Date) => formatTime(d, event.timeZone, event.startTime);
  const running = runners.filter((r) => !["DNF", "FINISHED"].includes(r.status));
  const late = running.filter((r) => r.cutoff !== "ON_TRACK").length;
  const withdrew = runners.filter((r) => r.status === "DNF").length;
  const active = alerts.filter((a) => a.status !== "RESOLVED").length;
  const aid = stations.filter((s) => s.kind === "AID_STATION").length;

  return (
    <>
      <div className="mx-auto max-w-7xl px-5 pt-8 pb-6 sm:px-8 sm:pt-10">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
          <div>
            <h1 className="text-4xl font-black tracking-tight sm:text-5xl">{event.title}</h1>
            <p className="mt-1.5 text-lg text-muted">{event.location}. {formatKm(route.totalDistanceM)} km with {formatMetres(route.elevationGainM)} of climbing, started at {time(event.startTime)}.</p>
          </div>
          <p className="sm:text-right"><span className="block text-sm font-semibold text-muted">Race time</span><span className="text-4xl font-black sm:text-5xl"><RaceClock start={event.startTime.toISOString()} initialSeconds={elapsed} /></span></p>
        </div>
        <p className="mt-5 max-w-[80ch] text-lg">
          <strong>{running.length} of {runners.length}</strong> runners are on the course{withdrew > 0 && <> and {withdrew} withdrew</>}.{" "}
          {late > 0 ? <strong className="text-warn">{plural(late, "runner")} may not reach the next station in time.</strong> : "Everyone is on schedule for the next station."}
        </p>
      </div>

      <FieldBoard profile={route.elevationProfile} stations={stations.map(({ sequence, name, distance, kind }) => ({ sequence, name, distance, kind }))}
        runners={runners.map((r) => ({
          bib: r.bib, name: r.name, gender: r.gender, nationality: r.nationality, distance: r.distance, elevation: r.elevation, battery: r.battery, state: runnerState(r), status: STATUS_LABEL[r.status],
          cutoff: r.status === "DNF" || r.status === "FINISHED" ? "" : CUTOFF_LABEL[r.cutoff], pace: r.pace ? `${formatPace(r.pace)} /km` : "", seen: r.seen ? time(r.seen) : "None",
        }))} />

      <div className="mx-auto grid max-w-7xl gap-x-12 gap-y-12 px-5 pt-14 sm:px-8 lg:grid-cols-[3fr_2fr]">
        <section aria-labelledby="stations-title">
          <h2 id="stations-title" className="text-2xl font-extrabold tracking-tight">{plural(aid, "aid station")} and the finish</h2>
          <ol className="mt-4 divide-y border-y">
            {stations.map((s) => (
              <li key={s.id} className="flex gap-4 py-3.5">
                <span className={cn("grid size-9 shrink-0 place-items-center rounded-full border-[3px] border-course font-extrabold text-course", s.kind === "FINISH" && "outline-2 outline-offset-2 outline-course")} aria-hidden>{s.kind === "FINISH" ? "" : s.sequence}</span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-lg leading-snug font-bold">{s.kind === "FINISH" ? `Finish, ${s.name}` : s.name}</h3>
                  <p className="text-muted">Km {formatKm(s.distance)} at {formatMetres(s.elevation)}. Closes at <time dateTime={s.cutoff.toISOString()} className="font-semibold text-ink">{time(s.cutoff)}</time>, race time {formatClock((s.cutoff.getTime() - event.startTime.getTime()) / 1000)}.</p>
                  {s.gear && <p className="mt-0.5 text-sm text-muted">{s.gear}</p>}
                </div>
                <p className="num shrink-0 text-right"><span className="block text-xl font-extrabold">{s.passed}</span><span className="text-sm text-muted">of {runners.length} in</span></p>
              </li>
            ))}
          </ol>
        </section>

        <div className="space-y-12">
          <section aria-labelledby="alerts-title">
            <h2 id="alerts-title" className="text-2xl font-extrabold tracking-tight">{active === 0 ? "No open alerts" : plural(active, "open alert")}</h2>
            <ul className="mt-4 divide-y border-y">
              {alerts.map((a) => {
                const open = a.status !== "RESOLVED";
                return (
                  <li key={a.id} className="py-3.5">
                    <p className="flex flex-wrap justify-between gap-x-4"><span className={cn("font-bold", open ? (a.severity === "MEDIUM" ? "text-warn" : "text-danger") : "text-muted")}>{INCIDENT_LABEL[a.type]}</span><span className="text-sm text-muted">{open ? "Open since" : "Closed, from"} <time dateTime={a.createdAt.toISOString()}>{time(a.createdAt)}</time></span></p>
                    <p>{a.name}, {a.bib}. {a.description}</p>
                    {a.unit && <p className="text-sm text-muted">Handled by {a.unit}</p>}
                  </li>
                );
              })}
            </ul>
          </section>
          <section aria-labelledby="units-title">
            <h2 id="units-title" className="text-2xl font-extrabold tracking-tight">Rescue units</h2>
            <ul className="mt-4 divide-y border-y">
              {units.map((u) => (
                <li key={u.id} className="flex justify-between gap-4 py-3.5">
                  <div><p className="font-bold">{u.callsign}</p><p className="text-muted">{SAR_LABEL[u.type]} at km {formatKm(u.distance)}</p></div>
                  <p className={cn("font-semibold", u.status === "AVAILABLE" ? "text-ok" : "text-warn")}>{u.status === "AVAILABLE" ? "Available" : "Dispatched"}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      <section aria-labelledby="check-title" className="mx-auto max-w-7xl px-5 pt-14 sm:px-8">
        <h2 id="check-title" className="text-2xl font-extrabold tracking-tight">Check a GPS position</h2>
        <p className="mt-1.5 mb-5 max-w-[65ch] text-muted">Matches one position to the course in PostGIS, the way every signal from a runner is measured.</p>
        <PositionCheck eventId={event.id} />
      </section>

      <footer className="mx-auto mt-16 max-w-7xl border-t px-5 py-6 text-sm text-muted sm:px-8">
        <p>{plural(points, "GPS point")} from the last two hours. Times are local to the race. {route.attribution} The course is a demonstration, not a guide for hiking.</p>
      </footer>
    </>
  );
}
