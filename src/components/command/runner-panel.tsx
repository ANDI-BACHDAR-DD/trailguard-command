"use client";

import { X } from "lucide-react";
import { useState, useTransition } from "react";
import { callBack, closeAlert, sendUnit } from "@/app/dashboard/races/actions";
import { ActButton } from "@/components/setup/act-button";
import { Button } from "@/components/ui/button";
import type { Course, Live, Track } from "@/lib/race/command";
import { CUTOFF_LABEL, INCIDENT_LABEL, SAR_LABEL, STATUS_LABEL } from "@/lib/race/labels";
import { cn, formatKm, formatMetres, formatPace, formatTime } from "@/lib/utils";
import { useMedical, type Intercepts } from "./data";
import type { LiveRunner } from "../map/marks";
import { marginText, minutes } from "./margin";
import type { Outlook } from "./outlook";

type Alert = Live["alerts"][number];

export function RunnerPanel({ course, live, runner, track, outlook, alert, intercepts, interceptError, onAlert, onClose, onChanged }: {
  course: Course; live: Live; runner: LiveRunner; track: Track | undefined; outlook: Outlook | null; alert: Alert | undefined; intercepts: Intercepts | undefined; interceptError: string | null;
  onAlert: (id: string) => void; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const { event, stations } = course;
  const time = (iso: string) => formatTime(new Date(iso), event.timeZone, new Date(event.start));
  const alerts = live.alerts.filter((a) => a.runnerId === runner.id);
  const next = stations.find((s) => s.distance > runner.distance + 1 && !track?.visits.some((v) => v.stationId === s.id));
  const out = ["DNF", "FINISHED"].includes(runner.status);
  const margin = next && runner.eta && !out ? Math.round((Date.parse(next.cutoff) - Date.parse(runner.eta)) / 60_000) : null;
  const gaps = live.gaps.filter((g) => g.runnerId === runner.id);
  const urgent = runner.status === "SOS_EMERGENCY" || runner.status === "HYPOTHERMIA_RISK";
  const medical = <MedicalCard key={runner.id} eventId={event.id} runner={runner} urgent={urgent} />;
  const facts: [string, string, boolean?][] = [
    ["On the course", `km ${formatKm(runner.distance)}`], ["Height", formatMetres(runner.elevation)],
    ["Last signal", runner.seen ? time(runner.seen) : "None yet", runner.silent !== null], ["Flat-ground pace", runner.pace ? `${formatPace(runner.pace)} /km` : "Not moving"],
    ["Heart rate", runner.heart ? `${runner.heart} bpm` : "Not sent"], ["Battery", runner.seen ? `${runner.battery}%` : "Not sent", !!runner.seen && runner.battery < 40],
  ];
  return (
    <section aria-label={runner.name} className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="text-2xl leading-tight font-black tracking-tight">{runner.name}</h2><p className="text-muted">{runner.bib}. {STATUS_LABEL[runner.status]}{runner.silent !== null && `, silent for ${runner.silent} min`}</p></div>
        <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close this runner"><X aria-hidden /></Button>
      </div>

      {alerts.map((a) => (
        <AlertCard key={a.id} alert={a} open={a.id === alert?.id} time={time} intercepts={a.id === alert?.id ? intercepts : undefined} error={a.id === alert?.id ? interceptError : null} hasUnits={live.units.length > 0} onOpen={() => onAlert(a.id)} onChanged={onChanged} />
      ))}

      {/* Whoever answers an emergency needs this before anything else. */}
      {urgent && medical}
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3">
        {facts.map(([name, value, bad]) => <div key={name}><dt className="text-sm text-muted">{name}</dt><dd className={cn("num text-lg leading-tight font-bold", bad && "text-warn")}>{value}</dd></div>)}
      </dl>
      {outlook?.ahead.probably && (
        <p className="mt-4 rounded-md bg-[#fdf0e2] px-3 py-2">At the usual pace {runner.name.split(" ")[0]} is <strong className="num">near km {formatKm(outlook.ahead.probably.likely)}</strong> by now, and most likely between km {formatKm(outlook.ahead.probably.from)} and {formatKm(outlook.ahead.probably.to)}.</p>
      )}
      {outlook ? (
        <div className="mt-4 border-t pt-3">
          <h3 className="font-bold">Expected ahead</h3>
          <ol className="mt-1">
            {outlook.arrivals.map(({ station, at, margin }, i) => (
              <li key={station.id} className={cn("num flex justify-between gap-3 py-1", i === 0 && "text-lg leading-snug font-bold")}>
                <span>{station.kind === "FINISH" ? `Finish, ${station.name}` : station.name}</span>
                <span className="shrink-0 text-right">{time(at)}<span className={cn("block text-sm font-normal", margin < 0 ? "!font-bold text-warn" : "text-muted")}>{marginText(margin)}</span></span>
              </li>
            ))}
          </ol>
          <p className="mt-1 text-sm text-muted">From this runner&apos;s own pace and every slope to come, with {outlook.stopMinutes} min at each stop.</p>
        </div>
      ) : next && !out && (
        <div className="mt-4 border-t pt-3">
          <p className="text-sm text-muted">Next, {next.name}, closes at {time(next.cutoff)}</p>
          <p className={cn("num text-lg font-bold", runner.cutoff !== "ON_TRACK" && "text-warn")}>{margin === null ? CUTOFF_LABEL[runner.cutoff] : marginText(margin * 60)}</p>
        </div>
      )}
      {gaps.length > 0 && (
        <ul className="mt-4 border-t pt-3">
          {gaps.map((g) => <li key={g.id} className="num flex items-center justify-between gap-3 py-0.5"><span className="flex items-center gap-2"><span aria-hidden className="w-6 border-t-4 border-dashed border-[#d97a00]" />Km {formatKm(g.from)} to {formatKm(g.to)} filled in</span><strong>{Math.round(g.confidence * 100)}% sure</strong></li>)}
        </ul>
      )}
      {!urgent && medical}
      {!!track?.visits.length && (
        <div className="mt-4 border-t pt-3">
          <h3 className="font-bold">Check-ins</h3>
          <ol className="mt-1">{track.visits.map((v) => <li key={v.stationId} className="num flex justify-between gap-3 py-0.5"><span>{stations.find((s) => s.id === v.stationId)?.name}</span><span className="shrink-0">{time(v.in)}<span className="text-muted">{v.dwell === null ? ", still there" : `, ${minutes(v.dwell)}`}</span></span></li>)}</ol>
        </div>
      )}
    </section>
  );
}

function AlertCard({ alert, open, time, intercepts, error, hasUnits, onOpen, onChanged }: { alert: Alert; open: boolean; time: (iso: string) => string; intercepts: Intercepts | undefined; error: string | null; hasUnits: boolean; onOpen: () => void; onChanged: () => Promise<void> }) {
  const [sending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const act = (action: () => Promise<{ error?: string }>) => async () => { const result = await action(); await onChanged(); return result; };
  const send = (unitId: string) => start(async () => { setProblem((await act(() => sendUnit(alert.id, unitId))()).error ?? null); });
  const sent = alert.status === "DISPATCHED";
  return (
    <div className={cn("mt-4 rounded-md p-3", alert.severity === "MEDIUM" ? "bg-[#fdf0e2]" : "bg-danger-soft")}>
      <p className="flex justify-between gap-3"><strong className={alert.severity === "MEDIUM" ? "text-warn" : "text-danger"}>{INCIDENT_LABEL[alert.type]}</strong><span className="text-sm">since {time(alert.at)}</span></p>
      <p className="mt-0.5">{alert.description}</p>
      {sent && <p className="mt-2 font-bold text-[#0d3866]">{alert.unit} is on its way{alert.eta && `, there at about ${time(alert.eta)}`}.</p>}
      {!open && !sent && hasUnits && <Button type="button" size="sm" variant="outline" className="mt-2" onClick={onOpen}>Find the nearest units</Button>}
      {open && !sent && (
        <div className="mt-3" aria-live="polite">
          {error ? <p className="text-danger">{error}</p> : !intercepts ? <p className="text-muted">Working out who gets there first.</p>
            : intercepts.options.length === 0 ? <p>{intercepts.busy ? "Every unit is on its way to another alert. Call one back to send it here." : "This race has no rescue units yet. Add them under Race setup."}</p>
            : <ul className="space-y-2">
                {intercepts.options.map((o, i) => (
                  <li key={o.unitId} className="rounded-md bg-paper p-3">
                    <p className="flex items-baseline justify-between gap-3"><strong>{o.callsign}</strong><span className="num text-xl font-extrabold">{minutes(o.seconds)}</span></p>
                    <p className="num text-sm text-muted">{SAR_LABEL[o.type]}, {formatKm(o.distance)} km by trail, {formatMetres(o.climb)} up{o.offTrail > 20 && `, ${formatMetres(o.offTrail)} off the trail`}</p>
                    <Button type="button" className="mt-2 w-full" size="sm" variant={i === 0 ? "default" : "outline"} disabled={sending} onClick={() => send(o.unitId)}>{sending ? "Sending" : `Send ${o.callsign}`}</Button>
                  </li>
                ))}
              </ul>}
        </div>
      )}
      {problem && <p role="alert" className="mt-2 font-semibold text-danger">{problem}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {sent && <ActButton action={act(() => callBack(alert.id))}>Call the unit back</ActButton>}
        <ActButton action={act(() => closeAlert(alert.id))} confirm={{ title: "Close this alert?", description: `Do this when the runner is safe or the matter is settled.${sent ? ` ${alert.unit} is then free for the next one.` : ""}`, action: "Close alert" }}>Close alert</ActButton>
      </div>
    </div>
  );
}

/** Closed until someone asks, because it is nobody's business otherwise. In an emergency it is open at once. */
function MedicalCard({ eventId, runner, urgent }: { eventId: string; runner: LiveRunner; urgent: boolean }) {
  const [asked, setAsked] = useState<boolean | null>(null);
  const open = asked ?? urgent;
  const { data, error } = useMedical(eventId, runner.id, open);
  if (!open) return <Button type="button" variant="outline" size="sm" className="mt-4 w-full" onClick={() => setAsked(true)}>Show medical card</Button>;
  return (
    <section aria-label="Medical card" className="mt-4 rounded-md border-2 border-danger p-3">
      <div className="flex items-start justify-between"><h3 className="font-bold text-danger">Medical card</h3><button type="button" className="text-sm font-semibold underline underline-offset-4" onClick={() => setAsked(false)}>Hide</button></div>
      {error ? <p className="mt-1 text-danger">{error.message}</p> : !data ? <p className="mt-1 text-muted">Loading.</p> : (
        <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-2">
          <div><dt className="text-sm text-muted">Blood type</dt><dd className="text-2xl leading-tight font-black">{data.blood ?? "Not given"}</dd></div>
          <div><dt className="text-sm text-muted">Allergies</dt><dd className="font-bold">{data.allergies ?? "None given"}</dd></div>
          <div className="col-span-2"><dt className="text-sm text-muted">Emergency contact</dt><dd className="font-bold">{data.contact ?? "Not given"}{data.phone && <>, <a href={`tel:${data.phone.replace(/[^\d+]/g, "")}`} className="num underline underline-offset-4">{data.phone}</a></>}</dd></div>
        </dl>
      )}
    </section>
  );
}
