"use client";

import { useEffect, useState } from "react";
import { formatClock } from "@/lib/utils";

/**
 * Time since the start, or until it. The server's value is shown until the page is awake, so both render the same text.
 * `speed` is how many race seconds pass per second: 1 in a real race, more in a simulated one, 0 when that has ended.
 */
export function RaceClock({ start, initialSeconds, speed = 1 }: { start: string; initialSeconds: number; speed?: number }) {
  const [seconds, setSeconds] = useState(initialSeconds);
  useEffect(() => {
    if (speed === 0) return;
    const began = Date.now();
    const timer = setInterval(() => setSeconds(speed === 1 ? (Date.now() - new Date(start).getTime()) / 1000 : initialSeconds + ((Date.now() - began) / 1000) * speed), speed === 1 ? 10_000 : 1000);
    return () => clearInterval(timer);
  }, [start, speed, initialSeconds]);
  return <span className="num">{formatClock(Math.abs(speed === 1 ? seconds : Math.max(initialSeconds, Math.min(seconds, initialSeconds + speed * 6))))}</span>;
}
