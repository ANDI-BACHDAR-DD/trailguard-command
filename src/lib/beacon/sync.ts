import { forget, waiting, type Stored } from "./queue";

export type NextStation = { name: string; distance_m: number; closes_at: string; projected_eta: string | null; cutoff_status: "ON_TRACK" | "AT_RISK" | "MISSED" };
export type Report = { status: string; distance_along_route_m: number; reconstructed_gaps: number; next_station: NextStation | null };
export type SyncResult =
  | { kind: "sent"; sent: number; report: Report | null; refused: string | null }
  | { kind: "waiting"; reason: "no-signal" | "busy"; retryMs: number }
  /** Sending again would not help: the link was replaced or the race is over. What is stored stays on the phone. */
  | { kind: "stopped"; message: string };

const BATCH = 200;
const TIMEOUT_MS = 20_000;

/**
 * Sends everything stored for a runner. A call for help goes first and alone, so it does not wait behind hours of
 * positions; the rest follows oldest first. A packet leaves the phone only after the server says it has it. If the
 * answer is lost on the way, the batch is sent again and the server recognises it.
 */
export async function sync(bib: string, key: string, send: typeof fetch = fetch): Promise<SyncResult> {
  let [sent, reconstructed] = [0, 0];
  let report: Report | null = null;
  let refused: string | null = null;
  while (true) {
    const all = await waiting(bib);
    if (all.length === 0) return { kind: "sent", sent, report, refused };
    const urgent = all.filter((s) => s.packet.is_sos);
    const batch: Stored[] = urgent.length ? urgent : all.slice(0, BATCH);

    let response: Response;
    try {
      response = await send("/api/v1/telemetry/ingest", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ packets: batch.map((s) => s.packet) }), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { kind: "waiting", reason: "no-signal", retryMs: 10_000 };
    }
    if (response.status === 401 || response.status === 403 || response.status === 409) {
      const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      return { kind: "stopped", message: body?.error?.message ?? "Race control does not accept this beacon any more." };
    }
    if (!response.ok) return { kind: "waiting", reason: "busy", retryMs: Math.max(5, Number(response.headers.get("retry-after")) || 15) * 1000 };

    const body = (await response.json().catch(() => null)) as { data?: { runners?: Report[]; rejected?: { message: string }[] } } | null;
    // An answer that is not ours, such as a hotel's login page, proves nothing about the packets.
    if (!body?.data) return { kind: "waiting", reason: "no-signal", retryMs: 15_000 };
    // Refused packets go too: they would be refused forever.
    await forget(batch.map((s) => s.id));
    sent += batch.length;
    const latest = body.data.runners?.[0];
    reconstructed += latest?.reconstructed_gaps ?? 0;
    if (latest) report = { ...latest, reconstructed_gaps: reconstructed };
    refused = body.data.rejected?.at(-1)?.message ?? refused;
  }
}
