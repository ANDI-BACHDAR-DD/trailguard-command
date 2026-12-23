import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { advanceSimulation, startSimulation, stopSimulation } from "@/lib/demo/simulator";
import { AppError } from "@/lib/errors";
import { readJson, route } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;
const body = z.object({ action: z.enum(["start", "advance", "stop"]) });

/** Starts, moves on or ends the simulated race. A browser cannot send JSON here from another site without asking first. */
export const POST = route<{ params: Promise<{ eventId: string }> }>("command.simulation", async (request, { params }) => {
  const user = await currentUser();
  if (!user) throw new AppError(401, "SIGNED_OUT", "You were logged out. Log in again.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new AppError(415, "NOT_JSON", "Send JSON.");
  const id = z.uuid().safeParse((await params).eventId);
  if (!id.success) throw new AppError(404, "NOT_FOUND", "This race does not exist.");
  const { action } = body.parse(await readJson(request, 1024));
  // Rebuilding a race is the expensive part. The demo account is shared, so this is for all its visitors together.
  if (action !== "advance") await rateLimit("simulation", user.id, 30, 600);
  const data = action === "start" ? await startSimulation(user.id, id.data) : action === "stop" ? await stopSimulation(user.id, id.data).then(() => ({ stopped: true })) : await advanceSimulation(user.id, id.data);
  return Response.json({ ok: true, data }, { headers: { "Cache-Control": "private, no-store" } });
});
