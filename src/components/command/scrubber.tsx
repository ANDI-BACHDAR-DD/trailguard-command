"use client";

import { useMemo } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { climbBetween } from "@/lib/geo/effort";
import { elevationAt, gradeAt } from "@/lib/geo/course";
import type { Course, Live } from "@/lib/race/command";
import { formatKm, formatMetres } from "@/lib/utils";
import { markOf, MARKS } from "../map/marks";

const MOST_POINTS = 500;

/** The course from the side. Moving along it moves a ring on the map; a click takes the map there. */
export function Scrubber({ course, live, selected, probably, onScrub, onGo }: { course: Course; live: Live; selected: string | null; probably: { from: number; likely: number; to: number } | null; onScrub: (m: number | null) => void; onGo: (m: number) => void }) {
  const { profile, total } = course.route;
  const data = useMemo(() => { const every = Math.ceil(profile.length / MOST_POINTS); return profile.filter((_, i) => i % every === 0 || i === profile.length - 1).map((p) => ({ m: p.dist_m, ele: p.ele_m })); }, [profile]);
  const step = [1, 2, 5, 10, 20, 50].find((km) => total / 1000 / km <= 12) ?? 100;
  const ticks = Array.from({ length: Math.floor(total / 1000 / step) + 1 }, (_, i) => i * step * 1000);
  const chosen = live.runners.find((r) => r.id === selected);
  const next = chosen && course.stations.find((s) => s.distance > chosen.distance + 1);
  const pointed = (state: { activeLabel?: string | number | undefined }) => (state.activeLabel === undefined ? null : Number(state.activeLabel));
  return (
    <figure className="h-44 bg-paper pt-2 pr-3" aria-label="Elevation profile. Move along it to find a place on the map.">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 14, right: 8, bottom: 0, left: 0 }} onMouseMove={(s) => onScrub(pointed(s))} onMouseLeave={() => onScrub(null)} onClick={(s) => { const m = pointed(s); if (m !== null) onGo(m); }}>
          <CartesianGrid vertical={false} stroke="#9a6a3c" strokeOpacity={0.25} />
          <XAxis dataKey="m" type="number" domain={[0, total]} ticks={ticks} tickFormatter={(m: number) => (m === 0 ? "0 km" : String(m / 1000))} tick={{ fontSize: 12, fill: "#4b5d55" }} tickLine={false} axisLine={{ stroke: "#16241f" }} height={22} />
          <YAxis dataKey="ele" domain={[0, "auto"]} tickCount={4} tickFormatter={(m: number) => m.toLocaleString("en-US")} tick={{ fontSize: 12, fill: "#7d532c" }} tickLine={false} axisLine={false} width={48} />
          {live.gaps.filter((g) => !selected || g.runnerId === selected).map((g) => <ReferenceArea key={g.id} x1={g.from} x2={g.to} fill="#d97a00" fillOpacity={0.22} strokeOpacity={0} />)}
          {probably && <ReferenceArea x1={probably.from} x2={probably.to} fill="#d97a00" fillOpacity={0.4} strokeOpacity={0} />}
          <Area dataKey="ele" type="linear" stroke="#8e1f7b" strokeWidth={2} fill="#e8e9c4" fillOpacity={0.9} isAnimationActive={false} dot={false} activeDot={{ r: 5, stroke: "#16241f", strokeWidth: 3, fill: "#fff" }} />
          {course.stations.map((s) => <ReferenceLine key={s.id} x={s.distance} stroke="#8e1f7b" strokeOpacity={0.55} strokeDasharray="2 3" label={{ value: s.kind === "FINISH" ? "F" : s.sequence, position: "top", fill: "#8e1f7b", fontSize: 12, fontWeight: 800 }} />)}
          {live.runners.filter((r) => r.seen && r.id !== selected).map((r) => <ReferenceDot key={r.id} x={r.distance} y={elevationAt(profile, r.distance)} r={3.5} fill={MARKS[markOf(r)].hex} stroke="#fff" strokeWidth={1} />)}
          {chosen?.seen && <ReferenceDot x={chosen.distance} y={elevationAt(profile, chosen.distance)} r={7} fill={MARKS[markOf(chosen)].hex} stroke="#16241f" strokeWidth={3} />}
          {probably && <ReferenceDot x={probably.likely} y={elevationAt(profile, probably.likely)} r={6} fill="#fff" stroke="#a84e00" strokeWidth={2.5} strokeDasharray="3 2" />}
          <Tooltip isAnimationActive={false} cursor={{ stroke: "#16241f", strokeWidth: 1.5 }} content={({ active, label }) => {
            if (!active || label === undefined) return null;
            const m = Number(label);
            return (
              <p className="num rounded-md bg-ink px-3 py-2 text-sm leading-snug text-white">
                <strong>km {formatKm(m)}</strong>, {formatMetres(elevationAt(profile, m))}<br />{Math.abs(Math.round(gradeAt(profile, m) * 100))}% {gradeAt(profile, m) < 0 ? "down" : "up"} from here
                {chosen && m > chosen.distance && <><br />{formatKm(m - chosen.distance)} km and {formatMetres(climbBetween(profile, chosen.distance, m))} up from {chosen.name.split(" ")[0]}</>}
              </p>
            );
          }} />
        </AreaChart>
      </ResponsiveContainer>
      {chosen && next && <figcaption className="sr-only">{chosen.name} is at km {formatKm(chosen.distance)}, {formatKm(next.distance - chosen.distance)} km before {next.name}.</figcaption>}
    </figure>
  );
}
