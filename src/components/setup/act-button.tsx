"use client";

import { useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/confirm";
import type { FormState } from "@/lib/form";

type Props = { action: () => Promise<FormState>; children: ReactNode; confirm?: { title: string; description: string; action: string } } & Pick<ComponentProps<typeof Button>, "variant" | "size" | "className" | "aria-label">;

/** A button for one change on the server, asking first when the change cannot be undone. Says so when it did not work. */
export function ActButton({ action, children, confirm, ...button }: Props) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = () => start(async () => { setError((await action())?.error ?? null); });
  const trigger = <Button type="button" variant="outline" size="sm" disabled={pending} {...button} {...(!confirm && { onClick: run })}>{children}</Button>;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      {confirm ? <Confirm trigger={trigger} {...confirm} onConfirm={run} /> : trigger}
      {error && <span role="alert" className="max-w-64 text-right text-sm text-danger">{error}</span>}
    </span>
  );
}
