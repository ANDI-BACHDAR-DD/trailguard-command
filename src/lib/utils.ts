import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatKm = (metres: number) => oneDecimal.format(metres / 1000);
export const formatMetres = (metres: number) => `${whole.format(metres)}\u00a0m`;

/** 7:05 for seven hours and five minutes, the way race clocks are read. */
export function formatClock(seconds: number): string {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** 5:20 for five minutes and twenty seconds per kilometre. */
export function formatPace(minutesPerKm: number): string {
  const seconds = Math.round(minutesPerKm * 60);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** 14:30, in the time zone of the race. A weekday is added when it is not the day the race started. */
export function formatTime(date: Date, timeZone: string, raceStart?: Date): string {
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(d);
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", ...(raceStart && day(date) !== day(raceStart) && { weekday: "short" }) }).format(date);
}

/** plural(1, "runner") is "1 runner". Only for nouns that take an s. */
export const plural = (n: number, noun: string) => `${whole.format(n)} ${noun}${n === 1 ? "" : "s"}`;
