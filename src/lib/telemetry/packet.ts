import { z } from "zod";

export const MAX_PACKETS = 500;
export const MAX_BODY_BYTES = 512 * 1024;

const bib = z.string().trim().toUpperCase().regex(/^[A-Z0-9]+(-[A-Z0-9]+)*$/, "Use letters, digits and dashes.").max(20);
const optionalInt = (min: number, max: number) => z.number().min(min).max(max).transform(Math.round).nullish().transform((v) => v ?? null);

/** F-04. One GPS packet, as beacons and gateways send it. */
export const packetSchema = z.object({
  bib_number: bib,
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  elevation_m: z.number().min(-500).max(9000).nullish(),
  heart_rate: optionalInt(20, 250),
  battery_pct: optionalInt(0, 100),
  recorded_at: z.iso.datetime({ offset: true, message: "Use ISO 8601 with a time zone, like 2026-12-23T04:12:00Z." }).transform((v) => Date.parse(v)),
  is_sos: z.boolean().default(false),
}).refine((p) => (p.lat == null) === (p.lng == null), { message: "Send lat and lng together.", path: ["lat"] })
  // A call for help is never refused for want of a satellite.
  .refine((p) => p.lat != null || p.is_sos, { message: "Only an SOS may come without a position.", path: ["lat"] });
export type Packet = z.output<typeof packetSchema>;

const envelope = z.union([
  z.object({ packets: z.array(z.unknown()).min(1, "Send at least one packet.").max(MAX_PACKETS, `Send at most ${MAX_PACKETS} packets per request.`) }).transform((b) => b.packets),
  z.record(z.string(), z.unknown()).transform((packet) => [packet as unknown]),
]);

export type Rejection = { index: number; code: string; message: string };

/**
 * Checks every packet on its own. One broken packet must not hold back the rest: a beacon that keeps resending a refused
 * batch would never deliver the positions behind it.
 */
export function readPackets(body: unknown): { packets: { index: number; packet: Packet }[]; rejected: Rejection[] } {
  const isBatch = typeof body === "object" && body !== null && "packets" in body;
  const raw = isBatch ? envelope.options[0].parse(body) : envelope.options[1].parse(body);
  const packets: { index: number; packet: Packet }[] = [];
  const rejected: Rejection[] = [];
  raw.forEach((item, index) => {
    const result = packetSchema.safeParse(item);
    if (result.success) packets.push({ index, packet: result.data });
    else {
      const issue = result.error.issues[0]!;
      rejected.push({ index, code: "INVALID_PACKET", message: `${issue.path.join(".") || "packet"}: ${issue.message}` });
    }
  });
  return { packets, rejected };
}
