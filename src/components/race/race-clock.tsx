"use client";

import { useEffect, useState } from "react";
import { formatClock } from "@/lib/utils";

/** Time since the start, or until it. The server's value is shown until the page is awake, so both render the same text. */
export function RaceClock({ start, initialSeconds }: { start: string; initialSeconds: number }) {
  const [seconds, setSeconds] = useState(initialSeconds);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((Date.now() - new Date(start).getTime()) / 1000), 10_000);
    return () => clearInterval(timer);
  }, [start]);
  return <span className="num">{formatClock(Math.abs(seconds))}</span>;
}
