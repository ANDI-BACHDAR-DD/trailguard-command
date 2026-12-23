"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { saveRunners, saveStation, saveUnit } from "@/app/dashboard/races/actions";
import { Field, FormMessage, Input, Select, Textarea } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/form";

const EMPTY = { name: "", km: "", closes: "", radius: "100", gear: "" };

export function StationForm({ raceId, courseKm }: { raceId: string; courseKm: string }) {
  const [state, action] = useActionState<FormState, FormData>(saveStation.bind(null, raceId), {});
  const [values, setValues] = useState(EMPTY);
  // Emptied for the next station only after this one was saved.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.success) setValues(EMPTY);
  }
  const bind = (key: keyof typeof EMPTY) => ({ value: values[key], autoComplete: "off", onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })) });
  return (
    <form action={action} className="space-y-4" noValidate>
      <Field id="name" label="Name" error={state.fields?.name}>{(p) => <Input maxLength={80} {...bind("name")} {...p} />}</Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="km" label="At km" hint={`The course is ${courseKm} km.`} error={state.fields?.km}>{(p) => <Input inputMode="decimal" {...bind("km")} {...p} />}</Field>
        <Field id="closes" label="Closes at race time" hint="Hours and minutes, like 11:30" error={state.fields?.closes}>{(p) => <Input {...bind("closes")} {...p} />}</Field>
        <Field id="radius" label="Radius in metres" hint="Who counts as there" error={state.fields?.radius}>{(p) => <Input inputMode="numeric" {...bind("radius")} {...p} />}</Field>
      </div>
      <Field id="gear" label="Mandatory gear" hint="Optional" error={state.fields?.gear}>{(p) => <Input maxLength={200} {...bind("gear")} {...p} />}</Field>
      <FormMessage>{state.error}</FormMessage>
      <FormMessage tone="success">{state.success}</FormMessage>
      <SubmitButton pendingText="Adding" variant="outline">Add station</SubmitButton>
    </form>
  );
}

export function RunnerForm({ raceId }: { raceId: string }) {
  const [state, action] = useActionState<FormState, FormData>(saveRunners.bind(null, raceId), {});
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.success) setText("");
  }
  useEffect(() => { if (state.fields?.roster) box.current?.focus(); }, [state]);
  return (
    <form action={action} className="space-y-4" noValidate>
      <Field id="roster" label="Add runners" error={state.fields?.roster}
        hint={<>One per line: bib, name, M or F, country. You can paste from a spreadsheet, and add blood type, allergies, emergency contact and phone after that. Only you can see those four.</>}>
        {(p) => <Textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} placeholder={"101, Ayu Lestari, F, IDN\n102, Marco Bianchi, M, ITA, O+, Penicillin, Lucia Bianchi, +39 ..."} spellCheck={false} {...p} />}
      </Field>
      <FormMessage>{state.error}</FormMessage>
      <FormMessage tone="success">{state.success}</FormMessage>
      <SubmitButton pendingText="Adding" variant="outline">Add runners</SubmitButton>
    </form>
  );
}

const NEW_UNIT = { callsign: "", type: "MEDIC", unitKm: "0" };
export function UnitForm({ raceId }: { raceId: string }) {
  const [state, action] = useActionState<FormState, FormData>(saveUnit.bind(null, raceId), {});
  const [values, setValues] = useState(NEW_UNIT);
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.success) setValues(NEW_UNIT);
  }
  const bind = (key: keyof typeof NEW_UNIT) => ({ value: values[key], onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })) });
  return (
    <form action={action} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="callsign" label="Call sign" error={state.fields?.callsign}>{(p) => <Input maxLength={30} autoComplete="off" {...bind("callsign")} {...p} />}</Field>
        <Field id="type" label="Kind" error={state.fields?.type}>{(p) => <Select {...bind("type")} {...p}><option value="MEDIC">Medics</option><option value="SWEEPER">Sweepers</option><option value="EVAC_TEAM">Evacuation team</option></Select>}</Field>
        <Field id="unitKm" label="Waiting at km" error={state.fields?.unitKm}>{(p) => <Input inputMode="decimal" autoComplete="off" {...bind("unitKm")} {...p} />}</Field>
      </div>
      <FormMessage>{state.error}</FormMessage>
      <FormMessage tone="success">{state.success}</FormMessage>
      <SubmitButton pendingText="Adding" variant="outline">Add unit</SubmitButton>
    </form>
  );
}
