import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { asServer, type Tx } from "../db/client";
import { ingestKeys, runners } from "../db/schema";
import { AppError } from "../errors";

const KEY = /^tg_(beacon|gateway)_[A-Za-z0-9_-]{32}$/;

/** 192 random bits. A plain SHA-256 is enough for that; slow hashes exist for passwords people can guess. */
const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Makes a key for one runner's beacon, or for a gateway when no runner is given. Only the hash is stored, so the key can be shown once. */
export async function issueKey(tx: Tx, eventId: string, runnerId: string | null): Promise<string> {
  const kind = runnerId ? "tg_beacon_" : "tg_gateway_";
  const key = kind + randomBytes(24).toString("base64url");
  // Named columns only: organizers may not write the others, not even their defaults.
  await tx.execute(sql`insert into trailguard.ingest_keys (event_id, runner_id, key_prefix, key_hash) values (${eventId}, ${runnerId}, ${key.slice(0, kind.length + 4)}, ${hashKey(key)})`);
  return key;
}

export type Sender = { keyId: string; eventId: string; runner: { id: string; bib: string } | null };

/** Who is sending. One message for every failure, so it does not reveal which keys exist. */
export async function authenticateSender(authorization: string | null): Promise<Sender> {
  const refused = () => new AppError(401, "INVALID_KEY", "This key is not valid any more. Ask race control for a new beacon link.", { headers: { "WWW-Authenticate": "Bearer" } });
  const key = /^Bearer +(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!key || !KEY.test(key)) throw refused();
  return asServer(async (tx) => {
    const [found] = await tx.select({ keyId: ingestKeys.id, eventId: ingestKeys.eventId, runnerId: ingestKeys.runnerId, bib: runners.bibNumber })
      .from(ingestKeys).leftJoin(runners, eq(runners.id, ingestKeys.runnerId)).where(and(eq(ingestKeys.keyHash, hashKey(key)), isNull(ingestKeys.revokedAt)));
    if (!found) throw refused();
    // At most one write a minute per key, however busy it is.
    await tx.update(ingestKeys).set({ lastUsedAt: sql`now()` })
      .where(and(eq(ingestKeys.id, found.keyId), or(isNull(ingestKeys.lastUsedAt), lt(ingestKeys.lastUsedAt, sql`now() - interval '1 minute'`))));
    return { keyId: found.keyId, eventId: found.eventId, runner: found.runnerId && found.bib ? { id: found.runnerId, bib: found.bib } : null };
  });
}
