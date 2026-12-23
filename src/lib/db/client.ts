import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/lib/env";
import * as schema from "./schema";

type Database = PostgresJsDatabase<typeof schema> & { $client: postgres.Sql };
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { trailguardDb?: Database };

function connect(): Database {
  // prepare: false because Supabase's transaction pooler hands each transaction a different connection.
  const client = postgres(env().DATABASE_URL, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 10 });
  return drizzle(client, { schema });
}

export const db = () => (globalForDb.trailguardDb ??= connect());

/** The demo race and sign-in, where the server acts for itself. Callers scope the rows themselves. */
export const asServer = <T>(work: (tx: Tx) => Promise<T>) => db().transaction(work);

/**
 * Work on behalf of a signed-in user. The transaction drops to a role whose rows are filtered by row-level security,
 * so a query that forgets `where organizer_id = …` still cannot reach someone else's race or its medical data.
 * Both settings are local to the transaction, which makes them safe on a shared pool.
 */
export const asUser = <T>(userId: string, work: (tx: Tx) => Promise<T>) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    await tx.execute(sql`set local role trailguard_member`);
    return work(tx);
  });

/** Work for someone who is not signed in. The role reads the `public_*` views and nothing else, so no query here can reach a medical detail. */
export const asPublic = <T>(work: (tx: Tx) => Promise<T>) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`set local role trailguard_public`);
    return work(tx);
  });
