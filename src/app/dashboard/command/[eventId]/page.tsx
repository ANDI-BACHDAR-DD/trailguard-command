import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { CommandCenter } from "@/components/command/command-center";
import { requireMember } from "@/lib/auth";
import { loadCourse, loadLive } from "@/lib/race/command";

export const metadata: Metadata = { title: "Command center" };

export default async function CommandPage({ params }: PageProps<"/dashboard/command/[eventId]">) {
  const id = z.uuid().safeParse((await params).eventId);
  if (!id.success) notFound();
  const { user } = await requireMember(`/dashboard/command/${id.data}`);
  const course = await loadCourse(user.id, id.data);
  if (!course) notFound();
  const live = await loadLive(user.id, id.data);
  return <CommandCenter course={course} initial={live} initialSeconds={(new Date().getTime() - Date.parse(live.start)) / 1000} />;
}
