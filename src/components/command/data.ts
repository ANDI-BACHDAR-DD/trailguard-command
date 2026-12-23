"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Live, Medical, Track } from "@/lib/race/command";
import type { Intercept } from "@/lib/race/rescue";
import type { PlaceWeather } from "@/lib/risk/weather";

async function read<T>(path: string, init: RequestInit | AbortSignal): Promise<T> {
  const response = await fetch(path, init instanceof AbortSignal ? { signal: init } : init);
  const body = (await response.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
  if (!response.ok || !body?.data) throw new Error(body?.error?.message ?? "No answer from the server.");
  return body.data;
}

/** Asked for again every five seconds, and not while the page is in the background. */
export const useLive = (eventId: string, initial: Live) => useQuery({ queryKey: ["live", eventId], queryFn: ({ signal }) => read<Live>(`/api/command/${eventId}/live`, signal), initialData: initial, refetchInterval: 5000 });
export const useWeather = (eventId: string, simulated: boolean) => useQuery({ queryKey: ["weather", eventId, simulated], queryFn: ({ signal }) => read<PlaceWeather[]>(`/api/command/${eventId}/weather`, signal), refetchInterval: 10 * 60_000, staleTime: 5 * 60_000 });
/** `seen` is part of the key, so a track is fetched again exactly when its runner sent something new. */
export const useTrack = (eventId: string, runner: { id: string; seen: string | null } | undefined) => useQuery({ queryKey: ["track", eventId, runner?.id, runner?.seen], queryFn: ({ signal }) => read<Track>(`/api/command/${eventId}/runners/${runner!.id}`, signal), enabled: !!runner, placeholderData: (previous, query) => (query?.queryKey[2] === runner?.id ? previous : undefined) });
export const useMedical = (eventId: string, runnerId: string, open: boolean) => useQuery({ queryKey: ["medical", eventId, runnerId], queryFn: ({ signal }) => read<Medical>(`/api/command/${eventId}/runners/${runnerId}/medical`, signal), enabled: open, gcTime: 0 });
export type Intercepts = { options: Intercept[]; busy: number; dispatched: boolean };
/** Depends on where units and the alert are, so it is part of the key when any of that changes. */
export const useIntercepts = (eventId: string, alert: Live["alerts"][number] | undefined, units: Live["units"]) =>
  useQuery({ queryKey: ["intercepts", eventId, alert?.id, alert?.lat, alert?.lng, alert?.status, units.map((u) => `${u.status}${u.lat}${u.lng}`).join()], queryFn: ({ signal }) => read<Intercepts>(`/api/command/${eventId}/incidents/${alert!.id}/intercepts`, signal), enabled: !!alert, placeholderData: (previous, query) => (query?.queryKey[2] === alert?.id && query?.queryKey[5] === alert?.status ? previous : undefined) });

export function useRefresh(eventId: string) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["live", eventId] });
}

const STEP_MS = 3000;
export type SimulationControls = { pending: boolean; problem: string | null; start: () => void; stop: () => void };

/**
 * Keeps a simulated race going while someone looks at it, and starts or ends it. Every open page asks and the server
 * moves the race once, so it does not matter how many there are. `onStep` gets the race as it is after each step.
 */
export function useSimulation(eventId: string, running: boolean, onStep: (live: Live) => void): SimulationControls {
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const step = useRef(onStep);
  useEffect(() => { step.current = onStep; });
  useEffect(() => {
    if (!running) return;
    let [working, over] = [false, false];
    const advance = async () => {
      if (working || document.hidden) return;
      working = true;
      try {
        await send(eventId, "advance");
        await client.invalidateQueries({ queryKey: ["live", eventId] });
        const live = client.getQueryData<Live>(["live", eventId]);
        if (live && !over) { setProblem(null); step.current(live); }
      } catch (error) {
        if (!over) setProblem(`${(error as Error).message} Trying again.`);
      } finally {
        working = false;
      }
    };
    const timer = setInterval(() => void advance(), STEP_MS);
    return () => { over = true; clearInterval(timer); };
  }, [client, eventId, running]);
  const act = (action: "start" | "stop") => () => {
    setPending(true);
    setProblem(null);
    send(eventId, action).then(() => client.invalidateQueries()).catch((error: Error) => setProblem(error.message)).finally(() => setPending(false));
  };
  return { pending, problem, start: act("start"), stop: act("stop") };
}
const send = (eventId: string, action: string) => read<unknown>(`/api/command/${eventId}/simulation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
