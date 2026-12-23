"use client";

import { useActionState, useState } from "react";
import { saveRace } from "@/app/dashboard/races/actions";
import { CourseProfile } from "@/components/course/course-profile";
import { Field, FormMessage, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/form";
import type { ProfilePoint } from "@/lib/geo/course";
import { profileOf } from "@/lib/geo/distance";
import { climbBetween } from "@/lib/geo/effort";
import { GpxError, MAX_GPX_BYTES, parseGpx } from "@/lib/geo/gpx";
import { formatKm, formatMetres } from "@/lib/utils";

type Preview = { file: File; profile: ProfilePoint[]; climb: number };

/** The file is read in the browser first, so the course can be checked before anything is sent. The server reads it again. */
export function NewRaceForm({ timeZones, canSave }: { timeZones: string[]; canSave: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(saveRace, {});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [values, setValues] = useState(() => ({ title: "", location: "", start: "", limit: "", timeZone: "" }));
  const bind = (key: keyof typeof values) => ({ value: values[key], onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })) });

  const choose = async (file: File | undefined) => {
    setPreview(null);
    setProblem(null);
    if (!file) return;
    if (file.size > MAX_GPX_BYTES) return setProblem("This file is over 4 MB. Export the course with fewer points.");
    try {
      const { points, name } = parseGpx(await file.text());
      const profile = profileOf(points);
      if (profile.length < 2) return setProblem("The course in this file has no length.");
      setPreview({ file, profile, climb: climbBetween(profile, 0, profile.at(-1)!.dist_m) });
      setValues((v) => ({ ...v, title: v.title || name || "", timeZone: v.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone }));
    } catch (error) {
      setProblem(error instanceof GpxError ? error.message : "This file could not be read.");
    }
  };

  // React empties the form after every attempt, the file field included. The chosen file is kept here, so nobody has to pick it twice.
  const submit = (form: FormData) => {
    if (preview) form.set("gpx", preview.file);
    action(form);
  };

  return (
    <form action={submit} noValidate>
      <div className="mx-auto max-w-3xl px-5 sm:px-8">
        <Field id="gpx" label="Course as a GPX file" hint="Up to 4 MB, with elevation. Strava, Komoot, Garmin Connect and most mapping apps can export one." error={problem ?? (preview ? undefined : state.fields?.gpx)}>
          {(p) => <Input type="file" accept=".gpx,application/gpx+xml" onChange={(e) => void choose(e.target.files?.[0])} className="h-auto py-2 file:mr-4 file:rounded file:border-0 file:bg-course-soft file:px-3 file:py-1.5 file:font-semibold file:text-course" {...p} />}
        </Field>
      </div>
      {preview && (
        <section aria-label="Course preview" className="mt-8 bg-paper py-5">
          <p className="mx-auto mb-4 max-w-3xl px-5 text-lg sm:px-8"><strong>{formatKm(preview.profile.at(-1)!.dist_m)} km</strong> with <strong>{formatMetres(preview.climb)}</strong> of climbing in {preview.file.name}.</p>
          <CourseProfile profile={preview.profile} stations={[{ sequence: 1, name: "Finish", distance: preview.profile.at(-1)!.dist_m, kind: "FINISH" }]} runners={[]} className="h-60 sm:h-72" />
        </section>
      )}
      <div className="mx-auto mt-8 max-w-3xl space-y-5 px-5 sm:px-8">
        <Field id="title" label="Name of the race" error={state.fields?.title}>{(p) => <Input maxLength={120} autoComplete="off" {...bind("title")} {...p} />}</Field>
        <Field id="location" label="Where it takes place" error={state.fields?.location}>{(p) => <Input maxLength={120} autoComplete="off" {...bind("location")} {...p} />}</Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field id="start" label="Start, local time" error={state.fields?.start}>{(p) => <Input type="datetime-local" {...bind("start")} {...p} />}</Field>
          <Field id="timeZone" label="Time zone" error={state.fields?.timeZone}>{(p) => <Input list="time-zones" autoComplete="off" {...bind("timeZone")} {...p} />}</Field>
          <datalist id="time-zones">{timeZones.map((z) => <option key={z} value={z} />)}</datalist>
          <Field id="limit" label="Time limit in hours" hint="When the finish closes." error={state.fields?.limit}>{(p) => <Input inputMode="decimal" autoComplete="off" {...bind("limit")} {...p} />}</Field>
        </div>
        <FormMessage>{state.error}</FormMessage>
        {canSave ? <SubmitButton pendingText="Measuring the course">Create race</SubmitButton>
          : <p className="rounded-md bg-course-soft px-3.5 py-2.5 text-course-dark">You are in the shared demo. Try your own file here as much as you like; to keep a race, log out and create an account.</p>}
      </div>
    </form>
  );
}
