"use client";

import { useEffect, useRef, useState } from "react";

type Place = readonly [lng: number, lat: number];
type Thing = { id: string; lng: number | null; lat: number | null };
/** A little shorter than the time between two updates, so everything has arrived when the next one comes. */
const GLIDE_MS = 2400;
const FRAME_MS = 40;
/** In degrees, about three kilometres. Further than that is a correction, not a movement. */
const JUMP = 0.027;

/** Lets markers travel to their new places instead of jumping. For people who asked for less motion, they jump. */
export function useGlide(things: readonly Thing[]): ReadonlyMap<string, Place> {
  const [places, setPlaces] = useState<ReadonlyMap<string, Place>>(() => new Map());
  const now = useRef<ReadonlyMap<string, Place>>(places);
  useEffect(() => {
    const goals = new Map(things.flatMap((t): [string, Place][] => (t.lng === null || t.lat === null ? [] : [[t.id, [t.lng, t.lat]]])));
    const from = now.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const moves = [...goals].some(([id, [lng, lat]]) => { const f = from.get(id); return f && (f[0] !== lng || f[1] !== lat); });
    const began = performance.now();
    let [frame, last] = [0, -Infinity];
    const draw = (at: number) => {
      const share = still || !moves ? 1 : Math.min(1, Math.max(0, (at - began) / GLIDE_MS));
      if (share === 1 || at - last >= FRAME_MS) {
        last = at;
        now.current = new Map([...goals].map(([id, to]) => {
          const f = from.get(id);
          return [id, !f || Math.hypot(f[0] - to[0], f[1] - to[1]) > JUMP ? to : [f[0] + share * (to[0] - f[0]), f[1] + share * (to[1] - f[1])]];
        }));
        setPlaces(now.current);
      }
      if (share < 1) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [things]);
  return places;
}
