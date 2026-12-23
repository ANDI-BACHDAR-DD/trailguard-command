import { commandRoute } from "@/lib/command-api";
import { loadMedical } from "@/lib/race/command";

export const GET = commandRoute<"eventId" | "runnerId">("command.medical", (user, { eventId, runnerId }) => loadMedical(user, eventId, runnerId));
