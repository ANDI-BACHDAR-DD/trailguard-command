import { countWaiting, enqueue, loadNote, saveNote, waiting, type BeaconPacket } from "./queue";
import { positionAt, toProfile, walk, type PracticeCourse } from "./practice";
import { sync, type Report } from "./sync";
import type { ProfilePoint } from "../geo/course";

export type Session = {
  runner: { bib: string; name: string; distance_m: number; last_seen_at: string | null };
  race: { title: string; time_zone: string; starts_at: string; status: string };
  practice: { flat_kmh: number; course: PracticeCourse } | null;
};
export type Gps = "off" | "searching" | "ok" | "weak" | "denied" | "missing";
export type View = {
  phase: "opening" | "no-key" | "ready" | "stopped";
  message: string | null;
  session: Session | null;
  tracking: boolean;
  /** The race has not started, so nothing is recorded yet. */
  early: boolean;
  gps: Gps;
  link: "unknown" | "ok" | "no-signal" | "busy";
  waiting: number;
  deliveredAt: number | null;
  report: Report | null;
  reconstructed: number;
  refused: string | null;
  sos: { at: number; delivered: boolean } | null;
  practice: { muted: boolean; aside: boolean; distance: number | null };
};
export const FIRST_VIEW: View = {
  phase: "opening", message: null, session: null, tracking: false, early: false, gps: "off", link: "unknown", waiting: 0, deliveredAt: null, report: null,
  reconstructed: 0, refused: null, sos: null, practice: { muted: false, aside: false, distance: null },
};

const GPS_EVERY_MS = 15_000;
const PRACTICE_EVERY_MS = 5_000;
/** A fix this loose could be off the trail or on it. It is not worth an alarm. */
const LOOSE_FIX_M = 50;
/** Where "off the trail" puts the practice walk: past the 50 m that raise the alert. */
const ASIDE_M = 85;

type Fix = { lat: number; lng: number; elevation: number | null; accuracy: number; at: number };
type Walked = { distance: number; at: number };

/**
 * The beacon without its page: records positions, stores them, sends them, and keeps trying. Everything goes through the
 * phone's own storage first, an SOS included, so there is one path to test and nothing that only works with a signal.
 */
export class Beacon {
  private view = FIRST_VIEW;
  private readonly listeners = new Set<() => void>();
  private key: string | null = null;
  private profile: ProfilePoint[] | null = null;
  private walked: Walked | null = null;
  private fix: Fix | null = null;
  private used = 0;
  /** How far this phone's clock is from the server's. Positions are stored in the server's time. */
  private skew = 0;
  private watch: number | null = null;
  private ticking: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private again = false;
  private battery: number | null = null;
  private closed = false;
  /** Between the tap and the moment the call is stored. */
  private calling = false;

  constructor(private readonly bib: string, private readonly send: typeof fetch = (...args) => fetch(...args)) {}

  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  readonly snapshot = () => this.view;
  private set(change: Partial<View>) {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }
  private readonly now = () => Date.now() + this.skew;

  /** `fragment` is what stands after the # in the link: the key, unless this phone has been here before. */
  async open(fragment: string) {
    this.closed = false;
    const given = /^tg_beacon_[\w-]{20,}$/.test(fragment) ? fragment : null;
    if (given) await saveNote(this.bib, "key", given);
    this.key = given ?? (await loadNote<string>(this.bib, "key")) ?? null;
    if (!this.key) return this.set({ phase: "no-key" });
    this.walked = (await loadNote<Walked>(this.bib, "walked")) ?? null;
    const stored = await loadNote<Session>(this.bib, "session");
    if (stored) this.adopt(stored);
    if (this.walked) this.set({ practice: { ...this.view.practice, distance: this.walked.distance } });
    const left = await waiting(this.bib);
    const call = left.find((s) => s.packet.is_sos);
    this.set({ waiting: left.length, ...(call && { sos: { at: Date.parse(call.packet.recorded_at), delivered: false } }) });
    void this.readBattery();
    await this.refresh();
    // The phone restarted the page, not the runner: go on where it was.
    if (await loadNote<boolean>(this.bib, "tracking")) this.start();
    else if (this.view.waiting) void this.flush();
  }

  private adopt(session: Session) {
    this.profile = session.practice && toProfile(session.practice.course);
    this.set({ session, phase: "ready", early: this.isEarly(session) });
  }

  private readonly isEarly = (session: Session) => this.now() < Date.parse(session.race.starts_at);

  /** Asks the server whose beacon this is. Without a signal, what it said last time will do. */
  private async refresh(): Promise<void> {
    try {
      const response = await this.send("/api/v1/beacon", { headers: { Authorization: `Bearer ${this.key}` }, signal: AbortSignal.timeout(15_000) });
      const date = Date.parse(response.headers.get("date") ?? "");
      // The header has whole seconds, so a small difference means nothing.
      if (date && Math.abs(date - Date.now()) > 20_000) this.skew = date - Date.now();
      const body = (await response.json().catch(() => null)) as { data?: Session; error?: { message?: string } } | null;
      if (response.status === 401 || response.status === 403) return this.stop(body?.error?.message ?? "This beacon link is not valid any more.");
      if (!response.ok || !body?.data) throw new Error("no answer");
      this.adopt(body.data);
      this.set({ link: "ok" });
      await saveNote(this.bib, "session", body.data);
    } catch {
      this.set({ link: "no-signal" });
      if (!this.view.session && !this.closed) setTimeout(() => void (this.closed || this.refresh()), 10_000);
    }
  }

  private stop(message: string) {
    this.pause();
    this.set({ phase: "stopped", message });
  }

  start() {
    if (this.view.tracking || this.closed || this.view.phase !== "ready") return;
    this.set({ tracking: true, gps: this.profile ? "ok" : "searching" });
    if (!this.profile) {
      if (!("geolocation" in navigator)) return this.set({ tracking: false, gps: "missing" });
      this.watch = navigator.geolocation.watchPosition(this.onFix, this.onGpsError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
    }
    void saveNote(this.bib, "tracking", true);
    this.ticking = setInterval(() => void this.tick(), this.profile ? PRACTICE_EVERY_MS : GPS_EVERY_MS);
    void this.tick();
  }
  /** Stopped by the runner, and it stays stopped when the page is opened again. */
  pause() {
    this.halt();
    void saveNote(this.bib, "tracking", false);
  }
  private halt() {
    clearInterval(this.ticking);
    if (this.watch !== null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    this.set({ tracking: false, gps: this.view.gps === "denied" ? "denied" : "off" });
  }
  close() {
    this.closed = true;
    if (this.view.tracking) this.halt();
    clearTimeout(this.retry);
  }

  private readonly onFix = ({ coords, timestamp }: GeolocationPosition) => {
    const first = !this.fix;
    this.fix = { lat: coords.latitude, lng: coords.longitude, elevation: coords.altitude, accuracy: coords.accuracy, at: timestamp };
    this.set({ gps: coords.accuracy > LOOSE_FIX_M ? "weak" : "ok" });
    if (first) void this.tick();
  };
  private readonly onGpsError = (error: GeolocationPositionError) => {
    if (error.code === error.PERMISSION_DENIED) { this.pause(); this.set({ gps: "denied" }); }
    else this.set({ gps: "searching" });
  };

  private async tick() {
    const { session } = this.view;
    if (!session) return;
    const early = this.isEarly(session);
    if (early !== this.view.early) this.set({ early });
    if (early) return;
    const packet = this.profile ? await this.step() : this.measured();
    if (packet) await this.record(packet);
    else if (this.view.waiting) void this.flush();
  }

  private measured(): Partial<BeaconPacket> | null {
    const fix = this.fix;
    if (!fix || fix.at <= this.used || fix.accuracy > LOOSE_FIX_M) return null;
    this.used = fix.at;
    return { lat: fix.lat, lng: fix.lng, elevation_m: fix.elevation };
  }

  /** The practice walk: from where the runner was last known, at their own pace, including the time nobody heard from them. */
  private async step(): Promise<Partial<BeaconPacket>> {
    const { runner, practice } = this.view.session!;
    const now = this.now();
    const known: Walked = { distance: runner.distance_m, at: runner.last_seen_at ? Date.parse(runner.last_seen_at) : now };
    const from = this.walked && this.walked.at > known.at ? this.walked : known;
    const distance = walk(this.profile!, from.distance, Math.max(0, (now - from.at) / 1000), practice!.flat_kmh);
    this.walked = { distance, at: now };
    await saveNote(this.bib, "walked", this.walked);
    this.set({ practice: { ...this.view.practice, distance } });
    const at = positionAt(this.profile!, distance, this.view.practice.aside ? ASIDE_M : 0);
    return { lat: at.lat, lng: at.lng, elevation_m: at.elevation };
  }

  private async record(part: Partial<BeaconPacket>, sos = false) {
    await enqueue({ bib_number: this.bib, battery_pct: this.battery, ...part, recorded_at: new Date(this.now()).toISOString(), is_sos: sos });
    if (sos) this.calling = false;
    this.set({ waiting: await countWaiting(this.bib) });
    void this.flush();
  }

  /** One tap, no questions. Goes out with the last position there is, or with none: the server then uses the last one it has. */
  async callForHelp() {
    this.calling = true;
    this.set({ sos: { at: this.now(), delivered: false } });
    const at = this.profile && this.view.session ? await this.step() : this.fix ? { lat: this.fix.lat, lng: this.fix.lng, elevation_m: this.fix.elevation } : {};
    await this.record(at, true);
    // Rescuers need to see where the runner is from now on, whether tracking was on or not.
    this.start();
  }

  setPractice(change: Partial<Pick<View["practice"], "muted" | "aside">>) {
    this.set({ practice: { ...this.view.practice, ...change } });
    if (change.muted === false) void this.flush();
  }

  /** One delivery at a time. Asked again meanwhile, it goes round once more. */
  readonly flush = async (): Promise<void> => {
    if (!this.key || this.closed) return;
    if (this.view.practice.muted) return this.set({ link: "no-signal" });
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    clearTimeout(this.retry);
    try {
      const result = await sync(this.bib, this.key, this.send);
      const left = await waiting(this.bib);
      // Delivered means gone from this phone, which only happens after the server said it has it.
      const { sos } = this.view;
      const arrived = sos && !sos.delivered && !this.calling && !left.some((s) => s.packet.is_sos);
      this.set({ waiting: left.length, ...(arrived && { sos: { ...sos, delivered: true } }) });
      if (result.kind === "stopped") return this.stop(result.message);
      if (result.kind === "waiting") {
        this.set({ link: result.reason });
        // Someone waiting for help is tried again sooner.
        this.retry = setTimeout(() => void this.flush(), this.view.sos && !this.view.sos.delivered ? 4000 : result.retryMs);
        return;
      }
      const { session } = this.view;
      if (result.report && session) {
        const heard = { ...session, runner: { ...session.runner, distance_m: result.report.distance_along_route_m, last_seen_at: new Date(this.now()).toISOString() } };
        this.set({ session: heard });
        await saveNote(this.bib, "session", heard);
      }
      if (result.sent) {
        this.set({
          link: "ok", deliveredAt: this.now(), refused: result.refused, report: result.report ?? this.view.report,
          reconstructed: this.view.reconstructed + (result.report?.reconstructed_gaps ?? 0),
        });
      }
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; void this.flush(); }
    }
  };

  private async readBattery() {
    try {
      const manager = await (navigator as Navigator & { getBattery?: () => Promise<{ level: number; addEventListener: (type: "levelchange", listener: () => void) => void }> }).getBattery?.();
      if (!manager) return;
      const read = () => { this.battery = Math.round(manager.level * 100); };
      read();
      manager.addEventListener("levelchange", read);
    } catch { /* Not every browser tells. */ }
  }
}
