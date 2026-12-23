import { commandRoute } from "@/lib/command-api";
import { loadWeather } from "@/lib/race/command";

export const GET = commandRoute<"eventId">("command.weather", (userId, { eventId }) => loadWeather(userId, eventId));
