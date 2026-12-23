import "server-only";
import { z } from "zod";
import { currentUser } from "./auth";
import { AppError } from "./errors";
import { route } from "./http";

/** A read-only endpoint behind the command center: signed in, ids checked, never cached. Row-level security does the rest. */
export const commandRoute = <Keys extends string>(name: string, load: (userId: string, ids: Record<Keys, string>) => Promise<unknown>) =>
  route<{ params: Promise<Record<Keys, string>> }>(name, async (_request, { params }) => {
    const user = await currentUser();
    if (!user) throw new AppError(401, "SIGNED_OUT", "You were logged out. Log in again.");
    const ids = z.record(z.string(), z.uuid()).safeParse(await params);
    if (!ids.success) throw new AppError(404, "NOT_FOUND", "This does not exist.");
    return Response.json({ ok: true, data: await load(user.id, ids.data as Record<Keys, string>) }, { headers: { "Cache-Control": "private, no-store" } });
  });
