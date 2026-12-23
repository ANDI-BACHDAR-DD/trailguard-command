"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Beacon, type View } from "@/lib/beacon/engine";
import { cn, formatKm, formatTime, plural } from "@/lib/utils";
import { useOfflinePage, useWakeLock } from "./use-phone";

const Notice = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="mx-auto max-w-md px-5 pt-16"><h1 className="text-3xl font-black tracking-tight">{title}</h1><p className="mt-3 text-lg text-muted">{children}</p></main>
);

/** What a tired person with cold hands needs, largest first: is it working, how far to go, and the way to call for help. */
export default function BeaconScreen({ bib }: { bib: string }) {
  const [beacon] = useState(() => new Beacon(bib));
  const view = useSyncExternalStore(beacon.subscribe, beacon.snapshot);
  const kept = useOfflinePage();
  const awake = useWakeLock(view.tracking);

  useEffect(() => {
    const open = () => void beacon.open(location.hash.slice(1));
    open();
    const wake = () => { if (document.visibilityState === "visible") void beacon.flush(); };
    window.addEventListener("hashchange", open);
    window.addEventListener("online", beacon.flush);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("hashchange", open);
      window.removeEventListener("online", beacon.flush);
      document.removeEventListener("visibilitychange", wake);
      beacon.close();
    };
  }, [beacon]);

  if (view.phase === "no-key") return <Notice title={`Beacon ${bib}`}>This page needs the full link from race control, including the part after the #. Ask them for a new one.</Notice>;
  if (view.phase === "stopped") {
    return (
      <Notice title={`Beacon ${bib} has stopped`}>
        {view.message} {view.waiting > 0 && `${plural(view.waiting, "position")} could not be delivered and stay on this phone. `}
        <strong className="text-ink">If you need help, call race control or the emergency number.</strong>
      </Notice>
    );
  }
  const { session } = view;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col bg-paper">
      <header className="px-5 pt-5">
        <h1 className="text-4xl leading-none font-black tracking-tight">{bib}</h1>
        <p className="mt-1.5 text-muted">{session ? <>{session.runner.name}, {session.race.title}</> : "Connecting to race control."}</p>
      </header>

      <Signal view={view} />
      <div className="flex-1 space-y-6 px-5 py-5">
        {session && <Next view={view} />}
        {session && (view.tracking
          ? <div><Button type="button" variant="outline" className="h-14 w-full text-lg" onClick={() => beacon.pause()}>{session.practice ? "Stop the practice walk" : "Stop tracking"}</Button>
              <p className="mt-2 text-sm text-muted">{session.practice ? "A new position every 5 seconds, at the runner's own pace." : awake ? "The screen stays on. Keep this page open: a browser stops tracking when the phone is locked." : "Keep the screen on and this page open: a browser stops tracking when the phone is locked."}</p></div>
          : <div><Button type="button" className="h-14 w-full text-lg" onClick={() => beacon.start()}>{session.practice ? "Start the practice walk" : "Start tracking"}</Button>
              <p className="mt-2 text-sm text-muted">{session.practice ? "This is the example race, so your own location is not used. The beacon walks the course for you." : "Your location goes to race control every 15 seconds."}</p></div>)}
        {session?.practice && <Practice view={view} beacon={beacon} />}
        <p className="text-sm text-muted">{kept ? "This page is stored on the phone and opens without signal." : "Storing this page on the phone."}</p>
      </div>
      <Help view={view} onCall={() => void beacon.callForHelp()} />
    </main>
  );
}

const zoned = (view: View, at: number | string) => formatTime(new Date(at), view.session?.race.time_zone ?? "UTC");

function Signal({ view }: { view: View }) {
  const gps = { denied: "Location is blocked for this site. Allow it in the browser's settings, then start again.", missing: "This browser cannot give a location. Open the link in Chrome or Safari.", searching: "Looking for satellites.", weak: "The location is too rough to use. Step into the open if you can.", ok: null, off: null }[view.gps];
  const cut = view.link === "no-signal" || view.link === "busy";
  const [tone, title] = gps ? ["warn", gps] as const
    : view.early && view.tracking ? ["ok", `Ready. Positions are sent from the start at ${zoned(view, view.session!.race.starts_at)}.`] as const
    : cut && (view.tracking || view.waiting) ? ["warn", view.link === "busy" ? "Race control is busy. Trying again." : "No signal. Your track is kept on this phone."] as const
    : view.refused ? ["warn", view.refused] as const
    : view.tracking ? ["ok", view.deliveredAt ? "Race control can see you." : "Sending your first position."] as const
    : ["off", "Not tracking."] as const;
  return (
    <section aria-label="Signal" className={cn("mt-5 px-5 py-4", tone === "ok" && "bg-ok text-white", tone === "warn" && "bg-warn text-white", tone === "off" && "bg-ground")}>
      <p role="status" className="text-xl leading-snug font-bold">{title}</p>
      <p className="mt-1">
        {view.waiting > 0 ? `${plural(view.waiting, "position")} waiting to be sent. ` : ""}
        {view.deliveredAt ? `Last delivery at ${zoned(view, view.deliveredAt)}.` : view.session?.runner.last_seen_at ? `Race control last heard from this runner at ${zoned(view, view.session.runner.last_seen_at)}.` : "Nothing sent yet."}
      </p>
      {view.reconstructed > 0 && <p className="mt-1 font-semibold">Your way through the dead zone was filled in along the trail.</p>}
    </section>
  );
}

function Next({ view }: { view: View }) {
  const next = view.report?.next_station;
  const at = view.practice.distance ?? view.report?.distance_along_route_m ?? view.session!.runner.distance_m;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
      <div><dt className="text-sm text-muted">On the course</dt><dd className="num text-3xl font-extrabold">km {formatKm(view.report?.status === "OFF_COURSE" ? view.report.distance_along_route_m : at)}</dd></div>
      {next && <>
        <div><dt className="text-sm text-muted">To {next.name}</dt><dd className="num text-3xl font-extrabold">{formatKm(next.distance_m)} km</dd></div>
        <div><dt className="text-sm text-muted">It closes at</dt><dd className="num text-xl font-bold">{zoned(view, next.closes_at)}</dd></div>
        {next.projected_eta && <div><dt className="text-sm text-muted">At your pace, there at</dt><dd className={cn("num text-xl font-bold", next.cutoff_status !== "ON_TRACK" && "text-warn")}>{zoned(view, next.projected_eta)}</dd></div>}
      </>}
      {view.report?.status === "OFF_COURSE" && <p role="alert" className="col-span-2 rounded-md bg-danger-soft px-3.5 py-2.5 font-semibold text-danger">You are off the trail. Go back the way you came until you are on it.</p>}
    </dl>
  );
}

function Practice({ view, beacon }: { view: View; beacon: Beacon }) {
  const row = "flex items-start gap-3 py-3";
  return (
    <fieldset className="border-y">
      <legend className="sr-only">Try what goes wrong in the mountains</legend>
      <label className={row}><input type="checkbox" className="mt-1 size-5 shrink-0 accent-course" checked={view.practice.muted} onChange={(e) => beacon.setPractice({ muted: e.target.checked })} />
        <span><span className="font-semibold">No signal</span><span className="block text-sm text-muted">Positions stay on this phone until you switch it off again.</span></span></label>
      <label className={cn(row, "border-t")}><input type="checkbox" className="mt-1 size-5 shrink-0 accent-course" checked={view.practice.aside} onChange={(e) => beacon.setPractice({ aside: e.target.checked })} />
        <span><span className="font-semibold">85 m off the trail</span><span className="block text-sm text-muted">Race control gets an alert with the next position.</span></span></label>
    </fieldset>
  );
}

function Help({ view, onCall }: { view: View; onCall: () => void }) {
  const { sos } = view;
  return (
    <section aria-label="Emergency" className="sticky bottom-0 border-t bg-paper px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      {sos && (
        <p role="alert" className="mb-3 text-lg leading-snug font-bold text-danger">
          {sos.delivered ? `Race control has your SOS from ${zoned(view, sos.at)}. Stay where you are if it is safe, and keep warm.`
            : "Your SOS is stored and is sent the moment there is a signal. If you can, move to open ground or call the emergency number."}
        </p>
      )}
      <button type="button" onClick={onCall} className="h-20 w-full rounded-lg bg-danger text-2xl font-black text-white transition-colors hover:bg-[#8f2010] active:bg-[#741a0c]">{sos ? "Send SOS again" : "Send SOS"}</button>
      {!sos && <p className="mt-2 text-center text-sm text-muted">One tap calls race control to where you are.</p>}
    </section>
  );
}
