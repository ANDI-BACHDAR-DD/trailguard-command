"use client";

import { Check, Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { makeBeacon, makeGateway, type KeyResult } from "@/app/dashboard/races/actions";
import { Button } from "@/components/ui/button";

function Secret({ value, note, open }: { value: string; note: string; open?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* The text is selectable, so it can still be copied by hand. */ }
  };
  return (
    <div className="w-full rounded-md border border-course bg-course-soft p-3 text-left" role="status">
      <p className="text-sm">{note}</p>
      <p className="mt-2 text-sm break-all select-all">{value}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {open && <Button asChild size="sm"><a href={value} target="_blank" rel="noreferrer">Open the beacon</a></Button>}
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? "Copied" : "Copy"}</Button>
      </div>
    </div>
  );
}

function useKey(make: () => Promise<KeyResult>) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<KeyResult>({});
  return { pending, result, run: () => start(async () => setResult(await make())) };
}

export function BeaconButton({ runnerId, label = "New beacon link", variant = "outline" }: { runnerId: string; label?: string; variant?: "outline" | "default" }) {
  const { pending, result, run } = useKey(() => makeBeacon(runnerId));
  if (result.link) return <Secret value={result.link} open note="Open this on the runner's phone. It is shown once, and it replaces any earlier link." />;
  return <span className="inline-flex flex-col items-end gap-1"><Button type="button" size={variant === "default" ? "default" : "sm"} variant={variant} disabled={pending} onClick={run}>{pending ? "Making the link" : label}</Button>{result.error && <span role="alert" className="text-sm text-danger">{result.error}</span>}</span>;
}

export function GatewayButton({ raceId }: { raceId: string }) {
  const { pending, result, run } = useKey(() => makeGateway(raceId));
  if (result.key) return <Secret value={result.key} note="Copy it now. It is shown once." />;
  return <><Button type="button" variant="outline" disabled={pending} onClick={run}>{pending ? "Making the key" : "Make a gateway key"}</Button>{result.error && <p role="alert" className="mt-1 text-sm text-danger">{result.error}</p>}</>;
}
