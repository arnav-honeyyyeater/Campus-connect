import { ProfileView } from "@/components/moku/profile-view";
import { getUser } from "@/lib/moku/server/auth";

export default async function StudentProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const [{ username }, user] = await Promise.all([params, getUser()]);
  return (
    <ProfileView
      username={username}
      viewerId={user?.id}
      inboxEnabled={process.env.DM_ENABLED === "true"}
    />
  );
}
