import type { Metadata } from "next";
import { NewRaceForm } from "@/components/setup/new-race-form";
import { requireMember } from "@/lib/auth";

export const metadata: Metadata = { title: "New race" };

export default async function NewRacePage() {
  const { user } = await requireMember("/dashboard/races/new");
  return (
    <div className="pt-8 pb-20 sm:pt-12">
      <div className="mx-auto mb-8 max-w-3xl px-5 sm:px-8">
        <h1 className="text-4xl font-black tracking-tight">New race</h1>
        <p className="mt-2 max-w-[60ch] text-lg text-muted">Start with the course. Stations and runners come next.</p>
      </div>
      <NewRaceForm timeZones={Intl.supportedValuesOf("timeZone")} canSave={!user.isDemo} />
    </div>
  );
}
