import { commandRoute } from "@/lib/command-api";
import { loadTrack } from "@/lib/race/command";

export const GET = commandRoute<"eventId" | "runnerId">("command.track", (user, { eventId, runnerId }) => loadTrack(user, eventId, runnerId));
