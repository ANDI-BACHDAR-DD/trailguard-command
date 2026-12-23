"use client";

import { Button } from "@/components/ui/button";
import { SCENES, STORY } from "@/lib/demo/story";
import type { Live } from "@/lib/race/command";
import { cn } from "@/lib/utils";
import type { SimulationControls } from "./data";

export const minuteOf = (simulation: NonNullable<Live["simulation"]>) => (Date.parse(simulation.clock) - Date.parse(simulation.from)) / 60_000;

/** The story of the simulated race: what has happened, what is next, and a way to go and look. */
export function SimulationBar({ simulation, controls, runnerCount, following, onFollow, onScene }: {
  simulation: Live["simulation"]; controls: SimulationControls; runnerCount: number; following: boolean; onFollow: (on: boolean) => void; onScene: (bib: string) => void;
}) {
  const { pending, problem, start, stop } = controls;
  const trouble = problem && <p role="alert" className="mt-1 text-sm font-semibold text-danger">{problem}</p>;
  if (!simulation) {
    return (
      <div className="border-b bg-paper px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="button" size="sm" disabled={pending} onClick={start}>{pending ? "Starting the race" : `Start live race simulation (${runnerCount} runners)`}</Button>
          <p className="text-sm text-muted">Four minutes at {STORY.speed} times real speed: a dead zone, a runner lost in fog, and an SOS near the summit.</p>
        </div>
        {trouble}
      </div>
    );
  }
  const minute = minuteOf(simulation);
  const next = SCENES.findIndex((s) => s.minute > minute);
  return (
    <section aria-label="Race simulation" className="border-b bg-paper px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <p className="font-extrabold">{simulation.running ? `Simulated race, ${STORY.speed} times real speed` : "The simulated race has ended"}</p>
        {simulation.running && <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={following} onChange={(e) => onFollow(e.target.checked)} className="size-4 accent-[#8e1f7b]" />Take me to each event</label>}
        <div className="ml-auto flex gap-2">
          {!simulation.running && <Button type="button" size="sm" disabled={pending} onClick={start}>Run it again</Button>}
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={stop}>{pending ? "One moment" : simulation.running ? "End simulation" : "Back to the standing race"}</Button>
        </div>
      </div>
      <div role="progressbar" aria-label="Progress of the simulation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((minute / STORY.minutes) * 100)} className="mt-2 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full origin-left bg-course transition-transform duration-[3000ms] ease-linear" style={{ transform: `scaleX(${minute / STORY.minutes})` }} /></div>
      <ol className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 xl:grid-cols-4">
        {SCENES.map((s, i) => {
          const done = s.minute <= minute;
          return (
            <li key={s.title}>
              <button type="button" disabled={!done} onClick={() => onScene(s.bib)} className={cn("w-full rounded-sm px-1.5 py-1 text-left text-sm leading-snug", done ? "hover:bg-ground" : "text-muted")}>
                <span className={cn("block font-bold", done && "underline decoration-course decoration-2 underline-offset-4")}>{s.title}</span>
                <span className="block text-muted max-sm:hidden">{done ? s.detail : i === next ? `In about ${Math.max(1, Math.round(((s.minute - minute) * 60) / STORY.speed))} seconds` : "Later"}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {trouble}
    </section>
  );
}
