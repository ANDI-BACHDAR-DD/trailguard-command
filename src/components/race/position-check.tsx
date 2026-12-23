"use client";

import { useActionState, useRef, useState } from "react";
import { checkPosition, type PositionState } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Field, FormMessage, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatKm, formatMetres } from "@/lib/utils";

const EXAMPLES = [
  { label: "Lake camp, on the way out", lat: "-8.3919", lng: "116.4194", km: "20" },
  { label: "Lake camp, on the way back", lat: "-8.3919", lng: "116.4194", km: "75" },
  { label: "Lost below the crater rim", lat: "-8.3820", lng: "116.4420", km: "" },
] as const;

/** Sends one GPS position through the same spatial functions that telemetry will use. */
export function PositionCheck({ eventId }: { eventId: string }) {
  const [state, action] = useActionState<PositionState, FormData>(checkPosition, {});
  const [values, setValues] = useState<{ lat: string; lng: string; km: string }>({ ...EXAMPLES[0] });
  const form = useRef<HTMLFormElement>(null);
  const input = (key: keyof typeof values) => ({ value: values[key], inputMode: "decimal" as const, autoComplete: "off", onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })) });
  const { result } = state;
  return (
    <div className="grid gap-x-12 gap-y-6 lg:grid-cols-2">
      <form ref={form} action={action} className="space-y-4" noValidate>
        <input type="hidden" name="event" value={eventId} />
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map(({ label, ...example }) => (
            <Button key={label} type="button" variant="outline" size="sm" onClick={() => { setValues(example); requestAnimationFrame(() => form.current?.requestSubmit()); }}>{label}</Button>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="lat" label="Latitude" error={state.fields?.lat}>{(p) => <Input {...input("lat")} {...p} />}</Field>
          <Field id="lng" label="Longitude" error={state.fields?.lng}>{(p) => <Input {...input("lng")} {...p} />}</Field>
          <Field id="km" label="Last known km" hint="Optional" error={state.fields?.km}>{(p) => <Input {...input("km")} {...p} />}</Field>
        </div>
        <SubmitButton pendingText="Measuring">Find on course</SubmitButton>
        <FormMessage>{state.error}</FormMessage>
      </form>
      <div aria-live="polite">
        {result ? (
          <>
            <p className="text-3xl font-extrabold tracking-tight">{result.position.isOffCourse ? "Off course" : `Km ${formatKm(result.position.distanceM)}`}</p>
            <p className="mt-2 max-w-[52ch] text-muted">
              {result.position.isOffCourse
                ? <>{formatMetres(result.position.offsetM)} from the trail, which is more than the 50 m allowed. The nearest point is at km {formatKm(result.position.distanceM)}.</>
                : <>{result.position.offsetM < 1 ? "On the trail" : `${formatMetres(result.position.offsetM)} from the trail`} at {formatMetres(result.position.elevationM)}.{" "}
                    {result.station ? <>Inside the geofence of <span className="font-semibold text-ink">{result.station.name}</span>.</> : "Not at an aid station."}</>}
            </p>
            {result.lastKm === null && !result.position.isOffCourse && <p className="mt-2 max-w-[52ch] text-sm text-muted">Without a last known km, a place the course passes twice gets whichever visit is measured first.</p>}
          </>
        ) : <p className="max-w-[52ch] text-muted">The first two examples send the same coordinates. Only the last known distance differs, and so does the answer.</p>}
      </div>
    </div>
  );
}
