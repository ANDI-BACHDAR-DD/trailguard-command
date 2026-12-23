"use client";

import { useMemo, useState } from "react";
import { CourseProfile, type ProfileRunner, type ProfileStation } from "@/components/course/course-profile";
import { Input } from "@/components/ui/field";
import type { Profile } from "@/lib/geo/course";
import { cn, formatKm, formatMetres } from "@/lib/utils";

export type BoardRunner = ProfileRunner & { gender: "M" | "F"; nationality: string; status: string; elevation: number; cutoff: string; eta: string; pace: string; battery: number; seen: string; silent: string; urgent: boolean };

/** The profile and the list of runners, tied together: choosing someone in one marks them in the other. */
export function FieldBoard({ profile, stations, runners, gaps }: { profile: Profile; stations: ProfileStation[]; runners: BoardRunner[]; gaps: { bib: string; from: number; to: number }[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return runners.map((r, i) => ({ ...r, rank: i + 1 })).filter((r) => words.every((w) => `${r.bib} ${r.name}`.toLowerCase().includes(w)));
  }, [runners, search]);
  const toggle = (bib: string) => setSelected((current) => (current === bib ? null : bib));

  return (
    <>
      <div className="bg-paper pb-5"><CourseProfile profile={profile} stations={stations} runners={runners.filter((r) => r.seen)} gaps={selected ? gaps.filter((g) => g.bib === selected) : gaps} selected={selected} onSelect={toggle} /></div>
      <section aria-labelledby="field-title" className="mx-auto max-w-7xl px-5 pt-10 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="field-title" className="text-2xl font-extrabold tracking-tight">Runners, by distance covered</h2>
          <label className="w-full sm:w-72"><span className="sr-only">Find a runner by name or bib</span><Input type="search" placeholder="Name or bib" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        </div>
        <div className="mt-4 max-h-[34rem] overflow-auto rounded-md border bg-paper" tabIndex={0} role="region" aria-labelledby="field-title">
          <table className="w-full min-w-[56rem] text-left">
            <thead className="sticky top-0 z-10 bg-paper text-sm text-muted shadow-[0_1px_0_var(--color-line)]">
              <tr>{["", "Runner", "Distance", "Elevation", "Status", "Next cut-off", "Flat-ground pace", "Battery", "Last signal"].map((h, i) => <th key={h || "rank"} scope="col" className={cn("px-3 py-2.5 font-semibold", (i === 2 || i === 3 || i >= 6) && "text-right")}>{h || <span className="sr-only">Position</span>}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.bib} className={cn("border-t", selected === r.bib && "bg-course-soft")}>
                  <td className="w-10 px-3 py-2 text-right text-muted">{r.rank}</td>
                  <td className="px-3 py-2">
                    <button type="button" onClick={() => toggle(r.bib)} aria-pressed={selected === r.bib} className="text-left font-semibold underline-offset-4 hover:underline">{r.name}</button>
                    <span className="block text-sm text-muted">{r.bib}, {r.nationality}, {r.gender === "F" ? "women" : "men"}</span>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{formatKm(r.distance)} km</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{formatMetres(r.elevation)}</td>
                  <td className={cn("px-3 py-2", r.urgent && "font-bold text-danger")}>{r.status}</td>
                  <td className={cn("px-3 py-2", r.cutoff !== "On schedule" && "font-semibold text-warn")}>{r.cutoff}{r.eta && <span className="block text-sm font-normal text-muted">there at {r.eta}</span>}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{r.pace}</td>
                  <td className={cn("px-3 py-2 text-right", r.seen && r.battery < 40 && "font-semibold text-warn")}>{r.seen && `${r.battery}%`}</td>
                  <td className={cn("px-3 py-2 text-right whitespace-nowrap", r.silent && "font-semibold text-warn")}>{r.seen || "None yet"}{r.silent && <span className="block text-sm font-normal">{r.silent}</span>}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={9} className="px-4 py-8 text-center text-muted">{runners.length ? `No runner matches “${search}”.` : "No runners in this race yet. Add them under Race setup."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
