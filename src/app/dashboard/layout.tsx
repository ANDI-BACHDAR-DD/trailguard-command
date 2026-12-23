import { after } from "next/server";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { SubmitButton } from "@/components/ui/submit-button";
import { requireMember } from "@/lib/auth";
import { ensureSchedules } from "@/lib/qstash";
import { logout } from "../auth/actions";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireMember();
  after(ensureSchedules);
  return (
    <>
      <header className="border-b bg-paper">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-5 py-3 sm:px-8">
          <Logo href="/dashboard" />
          <span className="ml-auto hidden text-sm text-muted sm:inline">{profile.fullName}</span>
          <form action={logout} className="max-sm:ml-auto"><SubmitButton pendingText="Logging out" variant="outline" size="sm">Log out</SubmitButton></form>
        </div>
      </header>
      <main>{children}</main>
    </>
  );
}
