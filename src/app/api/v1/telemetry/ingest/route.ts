import { readJson, route } from "@/lib/http";
import { slidingLimit } from "@/lib/rate-limit";
import { ingest } from "@/lib/telemetry/ingest";
import { authenticateSender } from "@/lib/telemetry/keys";
import { MAX_BODY_BYTES, readPackets } from "@/lib/telemetry/packet";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * F-04. One packet, or up to 500 as { "packets": [...] }. Answers after everything is stored and judged, not before:
 * a beacon deletes its own copy when it sees this answer. Packets that were refused are listed with the reason, and
 * sending a batch again never stores anything twice.
 */
export const POST = route("telemetry.ingest", async (request) => {
  const sender = await authenticateSender(request.headers.get("authorization"));
  const { packets, rejected } = readPackets(await readJson(request, MAX_BODY_BYTES));
  // A call for help is never told to come back later.
  if (!packets.some(({ packet }) => packet.is_sos)) await slidingLimit(sender.runner ? "beacon" : "gateway", sender.keyId, sender.runner ? 60 : 300, 60);
  const report = await ingest(sender, packets);
  return Response.json({ ok: true, data: { ...report, rejected: [...rejected, ...report.rejected].sort((a, b) => a.index - b.index) } }, { headers: { "Cache-Control": "no-store" } });
});
