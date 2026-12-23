import { openDB, type DBSchema, type IDBPDatabase } from "idb";

export type BeaconPacket = { bib_number: string; lat?: number; lng?: number; elevation_m?: number | null; heart_rate?: number | null; battery_pct?: number | null; recorded_at: string; is_sos: boolean };
type Note = "key" | "session" | "walked" | "tracking";
export type Stored = { id: number; bib: string; packet: BeaconPacket };

interface BeaconDb extends DBSchema {
  packets: { key: number; value: Omit<Stored, "id"> & { id?: number }; indexes: { bib: string } };
  /** The key from the link, what the server said about the race, and how far the practice walk got. */
  notes: { key: string; value: unknown };
}
let db: Promise<IDBPDatabase<BeaconDb>> | undefined;
const open = () => (db ??= openDB<BeaconDb>("trailguard-beacon", 1, {
  upgrade(base) {
    base.createObjectStore("packets", { keyPath: "id", autoIncrement: true }).createIndex("bib", "bib");
    base.createObjectStore("notes");
  },
}));

/** Written to the phone before anything is sent, so a dead battery or a closed tab loses nothing. */
export const enqueue = async (packet: BeaconPacket) => { await (await open()).add("packets", { bib: packet.bib_number, packet }); };
export const waiting = async (bib: string): Promise<Stored[]> => (await (await open()).getAllFromIndex("packets", "bib", bib)) as Stored[];
export const countWaiting = async (bib: string) => (await open()).countFromIndex("packets", "bib", bib);
export async function forget(ids: readonly number[]) {
  const tx = (await open()).transaction("packets", "readwrite");
  await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
}
export const saveNote = async (bib: string, name: Note, value: unknown) => { await (await open()).put("notes", value, `${name}:${bib}`); };
export const loadNote = async <T>(bib: string, name: Note) => (await (await open()).get("notes", `${name}:${bib}`)) as T | undefined;
