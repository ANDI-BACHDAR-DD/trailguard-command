import { commandRoute } from "@/lib/command-api";
import { intercepts } from "@/lib/race/rescue";

export const GET = commandRoute<"eventId" | "incidentId">("command.intercepts", (user, { incidentId }) => intercepts(user, incidentId));
