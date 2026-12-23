"use client";

import { useId, useState } from "react";
import { elevationAt, type Profile } from "@/lib/geo/course";
import { cn, formatKm, formatMetres } from "@/lib/utils";
import { ceiling, Relief } from "./relief";

export type ProfileStation = { sequence: number; name: string; distance: number; kind: "AID_STATION" | "FINISH" };
export type ProfileRunner = { bib: string; name: string; distance: number; state: "ok" | "warn" | "silent" | "stopped" };

const STATE = {
  ok: { label: "On schedule", shape: "rounded-full bg-ok" },
  warn: { label: "Needs attention", shape: "rotate-45 bg-[#e8730c]" },
  silent: { label: "Out of contact", shape: "rounded-full bg-white border-[3px] !border-[#d97a00]" },
  stopped: { label: "Withdrew", shape: "bg-muted" },
} as const;

/** The course from the side with everyone on it. Point at a runner, tab to one, or pick one in the table. */
export function CourseProfile({ profile, stations, runners, gaps, selected, onSelect, className, showStates = true }: {
  profile: Profile; stations: readonly ProfileStation[]; runners: readonly ProfileRunner[]; gaps?: readonly { from: number; to: number }[]; selected?: string | null; onSelect?: (bib: string) => void; className?: string;
  /** Off for spectators, who are not told how a runner is doing. */
  showStates?: boolean;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const caption = useId();
  const total = profile.at(-1)!.dist_m;
  const top = ceiling(profile);
  const step = [1, 2, 5, 10, 20, 50, 100].find((km) => total / 1000 / km <= 8) ?? 200;
  const place = (distance: number) => ({ left: `${(distance / total) * 100}%`, bottom: `${(elevationAt(profile, distance) / top) * 100}%` });
  const shown = runners.find((r) => r.bib === (hovered ?? selected));
  const ticks = Array.from({ length: Math.floor(total / 1000 / step) + 1 }, (_, i) => i * step);

  return (
    <figure aria-labelledby={caption}>
      <div className={cn("relative mx-5 h-72 sm:mx-8 sm:h-96", className)}>
        <Relief profile={profile} {...(gaps && { gaps })} />
        {stations.map((s) => (
          <div key={s.sequence} className="absolute -translate-x-1/2 translate-y-1/2" style={place(s.distance)} title={`${s.name}, km ${formatKm(s.distance)}`}>
            {s.kind === "FINISH"
              ? <span className="block size-6 rounded-full border-[3px] border-course p-[2px] sm:size-7"><span className="block size-full rounded-full border-2 border-course" /></span>
              : <span className="block size-6 rounded-full border-[3px] border-course sm:size-7" />}
            <span className="absolute bottom-full left-1/2 -translate-x-1/2 text-lg leading-tight font-extrabold text-course" aria-hidden>{s.kind === "FINISH" ? "" : s.sequence}</span>
          </div>
        ))}
        {runners.map((r) => {
          const on = r.bib === shown?.bib;
          return (
            <button key={r.bib} type="button" aria-label={`${r.name}, ${r.bib}, km ${formatKm(r.distance)}`} aria-pressed={onSelect ? selected === r.bib : undefined}
              onClick={() => onSelect?.(r.bib)} onPointerEnter={() => setHovered(r.bib)} onPointerLeave={() => setHovered(null)} onFocus={() => setHovered(r.bib)} onBlur={() => setHovered(null)}
              className={cn("absolute grid size-6 -translate-x-1/2 translate-y-1/2 place-items-center rounded-full", on && "z-10")} style={place(r.distance)}>
              <span className={cn("block size-2.5 border border-white transition-transform", STATE[r.state].shape, on && "scale-175 ring-2 ring-ink")} />
            </button>
          );
        })}
        {shown && (
          <p className="pointer-events-none absolute z-20 w-max max-w-56 rounded-md bg-ink px-3 py-2 text-sm leading-snug text-white" role="status"
            style={{ bottom: `calc(${(elevationAt(profile, shown.distance) / top) * 100}% + 1.25rem)`, left: `${(shown.distance / total) * 100}%`, transform: `translateX(-${Math.min(90, Math.max(10, (shown.distance / total) * 100))}%)` }}>
            <span className="font-bold">{shown.name}</span><br />
            <span className="num">{shown.bib}, km {formatKm(shown.distance)}, {formatMetres(elevationAt(profile, shown.distance))}</span>
          </p>
        )}
      </div>
      <div className="relative mx-5 h-7 border-t border-ink text-sm text-muted sm:mx-8" aria-hidden>
        {ticks.map((km) => (
          <span key={km} className={cn("num absolute top-1", km === 0 ? "" : (km * 1000) / total > 0.97 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${Math.min(100, ((km * 1000) / total) * 100)}%` }}>{km === 0 ? "0 km" : km}</span>
        ))}
      </div>
      <figcaption id={caption} className="mt-2 flex flex-wrap gap-x-5 gap-y-1 px-5 text-sm sm:px-8 text-muted">
        <span className="sr-only">Elevation profile of the course with aid stations and runners.</span>
        {stations.some((s) => s.kind === "AID_STATION") && <span className="inline-flex items-center gap-2"><span className="size-4 rounded-full border-[2.5px] border-course" aria-hidden />Aid station</span>}
        {!!gaps?.length && <span className="inline-flex items-center gap-2"><span className="w-6 border-t-4 border-dashed border-[#d97a00]" aria-hidden />Reconstructed track</span>}
        {showStates && (Object.keys(STATE) as (keyof typeof STATE)[]).filter((k) => runners.some((r) => r.state === k)).map((k) => (
          <span key={k} className="inline-flex items-center gap-2"><span className={cn("size-2.5", STATE[k].shape)} aria-hidden />{STATE[k].label}</span>
        ))}
      </figcaption>
    </figure>
  );
}
