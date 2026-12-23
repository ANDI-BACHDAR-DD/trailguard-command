"use client";

import { Check, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { PublicLive, PublicRace } from "@/lib/race/public";
import { cn, formatClock, formatKm } from "@/lib/utils";

/** One runner for the people waiting for them: how far, which place, and when to expect them next. */
export function RunnerStory({ race, runner: r, total, clock, time, onClose }: { race: PublicRace; runner: PublicLive["runners"][number]; total: number; clock: string | null; time: (iso: string) => string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [opened] = useState(() => Date.now());
  const first = r.name.split(" ")[0];
  const reached = new Map(r.visits.map((v) => [v.stationId, v.at]));
  const running = r.status === "RACING" || r.status === "AT_AID_STATION";
  const next = running ? race.stations.find((s) => !reached.has(s.id) && s.distance > r.distance) : undefined;
  // A time that has already passed says nothing useful.
  const eta = next && r.eta && Date.parse(r.eta) > (clock ? Date.parse(clock) : opened) ? r.eta : null;
  const group = r.gender === "F" ? "women" : "men";
  const share = async () => {
    try { await navigator.clipboard.writeText(window.location.href); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { window.prompt("Copy this link", window.location.href); }
  };
  return (
    <section aria-label={r.name} className="rounded-md border-2 border-course bg-paper p-4">
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="text-2xl leading-tight font-black tracking-tight">{r.name}</h2><p className="text-muted">{[r.bib, r.nationality].filter(Boolean).join(", ")}</p></div>
        <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close this runner"><X aria-hidden /></Button>
      </div>
      <p className="num mt-3 text-lg leading-snug">
        {r.status === "DNF" ? <>{first} left the race at km {formatKm(r.distance)}.</>
          : r.finishedAt ? <><strong>Finished in {formatClock((Date.parse(r.finishedAt) - Date.parse(race.start)) / 1000)} hours</strong>, place {r.place} of {total}{r.genderPlace && `, ${r.genderPlace} among ${group}`}.</>
          : !r.seen ? <>No signal from {first} yet.</>
          : <><strong>Km {formatKm(r.distance)}</strong> of {formatKm(race.total)}{r.status === "AT_AID_STATION" && ", resting at an aid station"}. Place <strong>{r.place}</strong> of {total}{r.genderPlace && <>, <strong>{r.genderPlace}</strong> among {group}</>}.</>}
      </p>
      <div role="progressbar" aria-label="Share of the course done" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((r.distance / race.total) * 100)} className="mt-3 h-2 overflow-hidden rounded-full bg-line"><div className="h-full bg-course" style={{ width: `${(r.distance / race.total) * 100}%` }} /></div>
      {running && r.seen && <p className="num mt-2 text-sm text-muted">Last heard at {time(r.seen)}.</p>}
      <ol className="mt-4">
        {race.stations.map((s) => {
          const at = reached.get(s.id);
          return (
            <li key={s.id} className="num flex items-start gap-3 py-1.5">
              <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2", at ? "border-course bg-course text-white" : s === next ? "border-course" : "border-line")} aria-hidden>{at && <Check className="size-3.5" strokeWidth={3.5} />}</span>
              <span className={cn("flex-1", !at && s !== next && "text-muted")}>{s.kind === "FINISH" ? `Finish, ${s.name}` : s.name}<span className="block text-sm text-muted">Km {formatKm(s.distance)}</span></span>
              <span className="shrink-0 text-right">{at ? <strong>{time(at)}</strong> : s === next && eta ? <>about <strong>{time(eta)}</strong></> : null}</span>
            </li>
          );
        })}
      </ol>
      <Button type="button" variant="outline" size="sm" className="mt-3 w-full" onClick={() => void share()}><span aria-live="polite">{copied ? "Link copied" : `Copy the link to ${first}`}</span></Button>
    </section>
  );
}
