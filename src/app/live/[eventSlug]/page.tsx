import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { LiveRace } from "@/components/live/live-race";
import { loadPublicLive, loadPublicRace } from "@/lib/race/public";

export const dynamic = "force-dynamic";
const load = cache(loadPublicRace);

export async function generateMetadata({ params }: PageProps<"/live/[eventSlug]">): Promise<Metadata> {
  const race = await load((await params).eventSlug);
  if (!race) return { title: "Race not found" };
  const description = `Follow ${race.title} live: where every runner is on the course, the leaderboard, and who came through which aid station.`;
  return { title: `${race.title} live`, description, openGraph: { title: `${race.title} live`, description } };
}

export default async function LivePage({ params, searchParams }: PageProps<"/live/[eventSlug]">) {
  const { eventSlug } = await params;
  const { bib } = await searchParams;
  const race = await load(eventSlug);
  const live = race && (await loadPublicLive(eventSlug));
  if (!race || !live) notFound();
  const now = live.clock ? Date.parse(live.clock) : new Date().getTime();
  return <LiveRace race={race} initial={live} initialSeconds={(now - Date.parse(live.start)) / 1000} initialBib={typeof bib === "string" ? bib.slice(0, 40) : null} />;
}
