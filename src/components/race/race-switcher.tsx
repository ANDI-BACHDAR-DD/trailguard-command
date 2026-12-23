"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/field";

export function RaceSwitcher({ races, current }: { races: { id: string; title: string }[]; current: string }) {
  const router = useRouter();
  return (
    <label className="inline-flex items-center gap-2 text-sm font-semibold">Race
      <Select value={current} onChange={(e) => router.push(`/dashboard?race=${e.target.value}`)} className="h-9 w-auto max-w-64 text-sm">{races.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</Select>
    </label>
  );
}
