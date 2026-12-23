"use client";

import { useEffect, useState } from "react";

/** Keeps the screen on while tracking: a browser stops giving positions when the phone locks itself. */
export function useWakeLock(active: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let [lock, over]: [WakeLockSentinel | null, boolean] = [null, false];
    const ask = async () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request("screen");
        if (over) return void lock.release();
        setHeld(true);
        lock.addEventListener("release", () => setHeld(false));
      } catch { /* Refused when the battery is low. The page then says to keep the screen on by hand. */ }
    };
    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => { over = true; document.removeEventListener("visibilitychange", ask); void lock?.release(); };
  }, [active]);
  return held;
}

/** Stores the page and its files on the phone. True once they are all there. */
export function useOfflinePage(): boolean {
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    const onMessage = (event: MessageEvent) => { if ((event.data as { type?: string } | null)?.type === "kept") setKept(true); };
    navigator.serviceWorker.addEventListener("message", onMessage);
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.register("/beacon-sw.js", { scope: "/beacon/" });
        const worker = registration.active ?? registration.waiting ?? registration.installing;
        if (!worker) return;
        if (worker.state !== "activated") await new Promise<void>((done) => worker.addEventListener("statechange", () => { if (worker.state === "activated") done(); }));
        const files = performance.getEntriesByType("resource").map((r) => r.name).filter((url) => url.startsWith(`${location.origin}/_next/static/`));
        worker.postMessage({ type: "keep", page: location.pathname, files });
      } catch { /* Without it the beacon still stores and sends; it only cannot be opened again without signal. */ }
    })();
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
  return kept;
}
