import { notFound } from "next/navigation";
import { AuthView, type AuthMode } from "@/components/moku/auth-view";

const modes = new Set([
  "login",
  "signup",
  "confirm",
  "forgot",
  "reset",
  "resend",
]);

export default async function AuthPage({
  params,
  searchParams,
}: {
  params: Promise<{ view: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { view } = await params;
  if (!modes.has(view)) notFound();
  const query = await searchParams;
  const tokenHash =
    typeof query.token_hash === "string" ? query.token_hash : undefined;
  return (
    <AuthView
      key={view}
      mode={view as AuthMode}
      tokenHash={tokenHash}
      signupsOpen={process.env.SIGNUPS_ENABLED !== "false"}
    />
  );
}
