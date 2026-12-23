import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { deleteRunner, deleteStation, deleteUnit, publish, removeRace, stopKey, withdraw } from "../actions";
import { CourseProfile } from "@/components/course/course-profile";
import { ActButton } from "@/components/setup/act-button";
import { BeaconButton, GatewayButton } from "@/components/setup/key-buttons";
import { RunnerForm, StationForm, UnitForm } from "@/components/setup/setup-forms";
import { requireMember } from "@/lib/auth";
import { SAR_LABEL, STATUS_LABEL } from "@/lib/race/labels";
import { loadSetup } from "@/lib/race/setup";
import { formatClock, formatKm, formatMetres, formatTime, plural } from "@/lib/utils";

export const metadata: Metadata = { title: "Race setup" };

export default async function SetupPage({ params }: PageProps<"/dashboard/races/[id]">) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const { user } = await requireMember(`/dashboard/races/${id.data}`);
  const setup = await loadSetup(user.id, id.data);
  if (!setup) notFound();
  const { event, route, stations, runners, keys, units } = setup;
  const editable = !user.isDemo;
  const start = new Intl.DateTimeFormat("en-GB", { timeZone: event.timeZone, dateStyle: "full", timeStyle: "short" }).format(event.startTime);
  const gateways = keys.filter((k) => k.runnerId === null);
  const seen = (d: Date | null) => (d ? `last used ${formatTime(d, event.timeZone, event.startTime)}` : "not used yet");

  return (
    <div className="pb-20">
      <div className="mx-auto max-w-6xl px-5 pt-8 pb-6 sm:px-8 sm:pt-10">
        <h1 className="text-4xl font-black tracking-tight sm:text-5xl">{event.title}</h1>
        <p className="mt-2 text-lg text-muted">{event.location}. {formatKm(route.totalDistanceM)} km with {formatMetres(route.elevationGainM)} of climbing. Starts {start}, {event.timeZone.replaceAll("_", " ")}.</p>
        <p className="mt-3"><Link href={`/dashboard?race=${event.id}`} className="font-semibold text-course underline underline-offset-4">Go to race control</Link></p>
        {!editable && <p className="mt-5 max-w-[75ch] rounded-md bg-course-soft px-3.5 py-2.5 text-course-dark">This is the shared demo, so the race itself cannot be changed. Beacon links work: make one below and open it on your phone.</p>}
      </div>
      <div className="bg-paper py-5"><CourseProfile profile={route.elevationProfile} stations={stations.map((s) => ({ sequence: s.sequenceOrder, name: s.name, distance: s.distanceFromStartM, kind: s.kind }))} runners={[]} className="h-56 sm:h-72" /></div>

      <div className="mx-auto max-w-6xl space-y-16 px-5 pt-12 sm:px-8">
        <section aria-labelledby="stations-title" className="grid gap-x-14 gap-y-8 lg:grid-cols-2">
          <div>
            <h2 id="stations-title" className="text-2xl font-extrabold tracking-tight">Aid stations and cut-offs</h2>
            <ol className="mt-4 divide-y border-y">
              {stations.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-4 py-3">
                  <div>
                    <h3 className="text-lg leading-snug font-bold">{s.kind === "FINISH" ? s.name : `${s.sequenceOrder}. ${s.name}`}</h3>
                    <p className="text-muted">Km {formatKm(s.distanceFromStartM)} at {formatMetres(s.elevationM)}, closes at race time {formatClock((s.cotTime.getTime() - event.startTime.getTime()) / 1000)}</p>
                    {s.gearNote && <p className="text-sm text-muted">{s.gearNote}</p>}
                  </div>
                  {editable && s.kind === "AID_STATION" && <ActButton action={deleteStation.bind(null, event.id, s.id)} aria-label={`Remove ${s.name}`} confirm={{ title: `Remove ${s.name}?`, description: "Check-ins that runners already have there are removed too. This cannot be undone.", action: "Remove station" }}>Remove</ActButton>}
                </li>
              ))}
            </ol>
          </div>
          {editable && <div className="lg:pt-12"><StationForm raceId={event.id} courseKm={formatKm(route.totalDistanceM)} /></div>}
        </section>

        <section aria-labelledby="runners-title" className="grid gap-x-14 gap-y-8 lg:grid-cols-2">
          <div>
            <h2 id="runners-title" className="text-2xl font-extrabold tracking-tight">{runners.length ? plural(runners.length, "runner") : "No runners yet"}</h2>
            {runners.length > 0 && (
              <ul className="mt-4 max-h-[40rem] divide-y overflow-y-auto border-y">
                {runners.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
                    <div><p className="font-bold">{r.name}</p><p className="text-sm text-muted">{r.bib}. {r.seen ? STATUS_LABEL[r.status] : "No signal yet"}{keys.some((k) => k.runnerId === r.id) && ", has a beacon link"}</p></div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <BeaconButton runnerId={r.id} />
                      {editable && r.seen && !["DNF", "FINISHED"].includes(r.status) && <ActButton action={withdraw.bind(null, r.id)} confirm={{ title: `Withdraw ${r.name}?`, description: "They leave the race and their open alerts are closed. This cannot be undone.", action: "Withdraw runner" }}>Withdraw</ActButton>}
                      {editable && <ActButton action={deleteRunner.bind(null, event.id, r.id)} variant="ghost" aria-label={`Delete ${r.name}`} confirm={{ title: `Delete ${r.name}?`, description: "Their positions, check-ins, alerts and medical details are deleted. This cannot be undone.", action: "Delete runner" }}>Delete</ActButton>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {editable && <div className="lg:pt-12"><RunnerForm raceId={event.id} /></div>}
        </section>

        <section aria-labelledby="units-title" className="grid gap-x-14 gap-y-8 lg:grid-cols-2">
          <div>
            <h2 id="units-title" className="text-2xl font-extrabold tracking-tight">{units.length ? "Rescue units" : "No rescue units yet"}</h2>
            <p className="mt-2 max-w-[60ch] text-muted">The command center works out which of them reaches a runner in trouble first.</p>
            {units.length > 0 && (
              <ul className="mt-4 divide-y border-y">
                {units.map((u) => <li key={u.id} className="flex items-center justify-between gap-4 py-3"><p><strong>{u.callsign}</strong> <span className="text-muted">{SAR_LABEL[u.type]} at km {formatKm(u.distance)}{u.status === "DISPATCHED" && ", on its way to an alert"}</span></p>{editable && <ActButton action={deleteUnit.bind(null, event.id, u.id)} aria-label={`Remove ${u.callsign}`}>Remove</ActButton>}</li>)}
              </ul>
            )}
          </div>
          {editable && <div className="lg:pt-12"><UnitForm raceId={event.id} /></div>}
        </section>

        <section aria-labelledby="public-title">
          <h2 id="public-title" className="text-2xl font-extrabold tracking-tight">Page for family and spectators</h2>
          <p className="mt-2 max-w-[70ch] text-muted">Shows where every runner is along the course, the leaderboard and the check-ins, to anyone with the link. It never shows medical details, emergency contacts or alerts: a runner who called for help reads as racing there.</p>
          {event.isPublic && <p className="mt-3"><Link href={`/live/${event.slug}`} className="font-semibold text-course underline underline-offset-4">Open the public page</Link></p>}
          {editable && <div className="mt-4">{event.isPublic
            ? <ActButton key="off" action={publish.bind(null, event.id, false)}>Take the page offline</ActButton>
            : <ActButton key="on" action={publish.bind(null, event.id, true)} variant="default" confirm={{ title: "Make this race public?", description: "Names, bib numbers, nationalities and progress of all runners can then be seen by anyone with the link. You can take the page offline again at any time.", action: "Make public" }}>Make this race public</ActButton>}</div>}
        </section>

        {editable && (
          <section aria-labelledby="gateway-title">
            <h2 id="gateway-title" className="text-2xl font-extrabold tracking-tight">Other GPS trackers</h2>
            <p className="mt-2 max-w-[70ch] text-muted">Trackers that are not phones can report through a gateway of yours. It sends <code className="rounded bg-paper px-1">POST /api/v1/telemetry/ingest</code> with its key as a bearer token and up to 500 packets, each with <code className="rounded bg-paper px-1">bib_number</code>, <code className="rounded bg-paper px-1">lat</code>, <code className="rounded bg-paper px-1">lng</code> and <code className="rounded bg-paper px-1">recorded_at</code>.</p>
            {gateways.length > 0 && (
              <ul className="mt-4 max-w-xl divide-y border-y">
                {gateways.map((k) => <li key={k.id} className="flex items-center justify-between gap-4 py-3"><p><code>{k.prefix}…</code> <span className="text-muted">{seen(k.lastUsedAt)}</span></p><ActButton action={stopKey.bind(null, k.id)} confirm={{ title: "Stop this key?", description: "The gateway using it can no longer send positions. This cannot be undone.", action: "Stop key" }}>Stop</ActButton></li>)}
              </ul>
            )}
            <div className="mt-4 max-w-xl"><GatewayButton raceId={event.id} /></div>
          </section>
        )}

        {editable && (
          <section aria-labelledby="delete-title" className="border-t pt-8">
            <h2 id="delete-title" className="text-2xl font-extrabold tracking-tight">Delete this race</h2>
            <p className="mt-2 mb-4 max-w-[60ch] text-muted">Removes the course, the runners with their medical details, and every position.</p>
            <ActButton action={removeRace.bind(null, event.id)} variant="danger" size="default" confirm={{ title: `Delete ${event.title}?`, description: "Everything in this race is deleted for good.", action: "Delete race" }}>Delete race</ActButton>
          </section>
        )}
      </div>
    </div>
  );
}
