import { formatClock } from "@/lib/utils";

export const minutes = (seconds: number) => (seconds < 3600 ? `${Math.max(1, Math.round(seconds / 60))} min` : `${formatClock(seconds)} h`);
/** How a time compares with a cut-off, in words that need no plus or minus sign. */
export const marginText = (seconds: number) => (seconds >= 0 ? `${minutes(seconds)} to spare` : `${minutes(-seconds)} too late`);
