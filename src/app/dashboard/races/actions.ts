"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireMember, type User } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { explain } from "@/lib/explain";
import { errorFields, fieldErrors, type FormState } from "@/lib/form";
import { GpxError, longestStep, MAX_GPX_BYTES, parseGpx } from "@/lib/geo/gpx";
import { rateLimit } from "@/lib/rate-limit";
import { readRoster } from "@/lib/race/roster";
import { addRunners, addStation, addUnit, createRace, deleteRace, issueBeacon, issueGateway, removeRunner, removeStation, removeUnit, resolveIncident, revokeKey, setPublic, withdrawRunner } from "@/lib/race/setup";
import { dispatch, recall } from "@/lib/race/rescue";
import { fromLocal } from "@/lib/time-zone";

/** Everyone shares the demo account, so what one visitor typed there would greet the next. Trying things out needs no writing. */
function ownAccount(user: User) {
  if (user.isDemo) throw new AppError(403, "DEMO", "The demo race is shared, so it cannot be changed. Create an account to set up your own.");
}
const id = z.uuid("Load the page again.");
const text = (what: string, max: number) => z.string().trim().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters.`);
const number = (what: string, min: number, max: number) => z.string().trim().min(1, `Enter ${what}.`)
  // Half the world writes 8,5.
  .transform((v) => v.replace(/^(\d+),(\d+)$/, "$1.$2")).pipe(z.coerce.number<string>(`Enter ${what} as a number.`).min(min, `At least ${min}.`).max(max, `At most ${max}.`));

const race = z.object({
  title: text("a name for the race", 120), location: text("where it takes place", 120), timeZone: text("a time zone", 60), start: text("when it starts", 30),
  limit: number("the time limit in hours", 1, 240),
});

export async function saveRace(_: FormState, form: FormData): Promise<FormState> {
  const { user } = await requireMember("/dashboard/races/new");
  const parsed = race.safeParse(Object.fromEntries(form));
  const fields = parsed.success ? {} : fieldErrors(parsed.error);
  const start = parsed.success ? fromLocal(parsed.data.start, parsed.data.timeZone) : null;
  if (parsed.success && !start) fields[/^\d{4}-/.test(parsed.data.start) ? "timeZone" : "start"] = "Choose a time zone from the list and a full date and time.";
  const file = form.get("gpx");
  if (!(file instanceof File) || file.size === 0) fields.gpx = "Choose the GPX file of the course.";
  else if (file.size > MAX_GPX_BYTES) fields.gpx = "This file is over 4 MB. Export the course with fewer points.";
  if (!parsed.success || !start || Object.keys(fields).length) return { fields };
  let created: string;
  try {
    ownAccount(user);
    await rateLimit("create-race", user.id, 20, 3600);
    const course = parseGpx(await (file as File).text());
    if (longestStep(course.points) > 5000) return { fields: { gpx: "Two points in this file are more than 5 km apart, so part of the course is missing." } };
    created = await createRace(user.id, { title: parsed.data.title, location: parsed.data.location, timeZone: parsed.data.timeZone, start, limitHours: parsed.data.limit, courseName: course.name ?? parsed.data.title, points: course.points });
  } catch (error) {
    if (error instanceof GpxError) return { fields: { gpx: error.message } };
    return { error: explain("race.create", error) };
  }
  redirect(`/dashboard/races/${created}`);
}

/** Runs one change to a race and shows the page as it is afterwards. */
async function change(name: string, work: (user: User) => Promise<string | void>): Promise<FormState> {
  const { user } = await requireMember();
  try {
    await rateLimit("setup", user.id, 300, 600);
    const success = await work(user);
    revalidatePath("/dashboard", "layout");
    return { success: success ?? "Saved." };
  } catch (error) {
    return errorFields(error) ?? { error: explain(name, error) };
  }
}

const station = z.object({
  name: text("a name", 80), km: number("the distance in km", 0, 1000), radius: number("the radius in metres", 10, 1000), gear: z.string().trim().max(200, "Use at most 200 characters.").transform((v) => v || null),
  closes: z.string().trim().regex(/^\d{1,3}:[0-5]\d$/, "Write race time as hours and minutes, like 11:30.").transform((v) => { const [h, m] = v.split(":").map(Number) as [number, number]; return (h * 60 + m) * 60; }),
});
export async function saveStation(event: string, _: FormState, form: FormData): Promise<FormState> {
  const parsed = station.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };
  const { name, km, radius, gear, closes } = parsed.data;
  return change("station.add", async (user) => {
    ownAccount(user);
    await addStation(user.id, id.parse(event), { name, distance: km * 1000, closesAfterSeconds: closes, radius, gear });
    return `${name} was added.`;
  });
}
export const deleteStation = async (event: string, stationId: string) => change("station.remove", async (user) => { ownAccount(user); await removeStation(user.id, id.parse(event), id.parse(stationId)); });

export async function saveRunners(event: string, _: FormState, form: FormData): Promise<FormState> {
  const { entries, problems } = readRoster(String(form.get("roster") ?? "").slice(0, 200_000));
  if (problems.length) return { fields: { roster: `${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` And ${problems.length - 3} more lines.` : ""}` } };
  return change("runners.add", async (user) => {
    ownAccount(user);
    const added = await addRunners(user.id, id.parse(event), entries);
    return added === 1 ? "1 runner was added." : `${added} runners were added.`;
  });
}
export const deleteRunner = async (event: string, runnerId: string) => change("runner.remove", async (user) => { ownAccount(user); await removeRunner(user.id, id.parse(event), id.parse(runnerId)); });
export const withdraw = async (runnerId: string) => change("runner.withdraw", async (user) => { ownAccount(user); await withdrawRunner(user.id, id.parse(runnerId)); });
export const closeAlert = async (incidentId: string) => change("alert.close", async (user) => { await resolveIncident(user.id, id.parse(incidentId)); });
/** Open to the demo account too: it is what the demo is for, and the shared race is rebuilt regularly. */
export const sendUnit = async (incidentId: string, unitId: string) => change("alert.dispatch", async (user) => { const { callsign } = await dispatch(user.id, id.parse(incidentId), id.parse(unitId)); return `${callsign} is on its way.`; });
export const callBack = async (incidentId: string) => change("alert.recall", async (user) => { await recall(user.id, id.parse(incidentId)); });

const unit = z.object({ callsign: text("a call sign", 30), type: z.enum(["MEDIC", "SWEEPER", "EVAC_TEAM"], "Choose what kind of unit this is."), unitKm: number("the distance in km", 0, 1000) });
export async function saveUnit(event: string, _: FormState, form: FormData): Promise<FormState> {
  const parsed = unit.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };
  const { callsign, type, unitKm } = parsed.data;
  return change("unit.add", async (user) => { ownAccount(user); await addUnit(user.id, id.parse(event), { callsign, type, distance: unitKm * 1000 }); return `${callsign} was added.`; });
}
export const deleteUnit = async (event: string, unitId: string) => change("unit.remove", async (user) => { ownAccount(user); await removeUnit(user.id, id.parse(event), id.parse(unitId)); });
export const stopKey = async (keyId: string) => change("key.revoke", async (user) => { ownAccount(user); await revokeKey(user.id, id.parse(keyId)); });

export const publish = async (event: string, isPublic: boolean) => change("race.publish", async (user) => { ownAccount(user); await setPublic(user.id, id.parse(event), isPublic); });

export async function removeRace(event: string): Promise<FormState> {
  const result = await change("race.delete", async (user) => { ownAccount(user); await deleteRace(user.id, id.parse(event)); });
  if (result.error) return result;
  redirect("/dashboard");
}

export type KeyResult = { link?: string; key?: string; error?: string };
/** The link opens the beacon. Its key comes after the #, so it reaches no server log on the way. */
export async function makeBeacon(runnerId: string): Promise<KeyResult> {
  const { user } = await requireMember();
  try {
    await rateLimit("beacon-link", user.id, user.isDemo ? 200 : 600, 3600);
    const { bib, key } = await issueBeacon(user.id, id.parse(runnerId));
    revalidatePath("/dashboard", "layout");
    return { link: appUrl(`/beacon/${bib}#${key}`) };
  } catch (error) {
    return { error: explain("beacon.issue", error) };
  }
}
export async function makeGateway(event: string): Promise<KeyResult> {
  const { user } = await requireMember();
  try {
    ownAccount(user);
    await rateLimit("gateway-key", user.id, 20, 3600);
    const key = await issueGateway(user.id, id.parse(event));
    revalidatePath("/dashboard", "layout");
    return { key };
  } catch (error) {
    return { error: explain("gateway.issue", error) };
  }
}
