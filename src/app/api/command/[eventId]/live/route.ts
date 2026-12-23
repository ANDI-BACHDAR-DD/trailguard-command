import { commandRoute } from "@/lib/command-api";
import { loadLive } from "@/lib/race/command";

export const GET = commandRoute<"eventId">("command.live", (user, { eventId }) => loadLive(user, eventId));
