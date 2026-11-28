import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/moku/app-shell";
import { getUser } from "@/lib/moku/server/auth";
import { getProfile } from "@/lib/moku/server/profile";

export default async function ProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  const user = await getUser();
  if (!user) redirect("/auth/login");
  const profile = await getProfile(user.id);
  if (!profile) redirect("/onboarding");
  return (
    <AppShell
      profile={profile}
      inboxEnabled={process.env.DM_ENABLED === "true"}
    >
      {children}
    </AppShell>
  );
}
