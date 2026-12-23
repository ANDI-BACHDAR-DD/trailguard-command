"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Live, Medical, Track } from "@/lib/race/command";
import type { Intercept } from "@/lib/race/rescue";

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  const body = (await response.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
  if (!response.ok || !body?.data) throw new Error(body?.error?.message ?? "No answer from the server.");
  return body.data;
}

/** Asked for again every five seconds, and not while the page is in the background. */
export const useLive = (eventId: string, initial: Live) => useQuery({ queryKey: ["live", eventId], queryFn: ({ signal }) => read<Live>(`/api/command/${eventId}/live`, signal), initialData: initial, refetchInterval: 5000 });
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
