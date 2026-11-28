import { Avatar } from "@/components/ui/avatar";
import type { Profile } from "./types";

export function PersonAvatar({
  person,
  size = "md",
}: {
  person: Pick<Profile, "displayName" | "avatarUrl">;
  size?: "sm" | "md" | "lg" | "xl";
}) {
  return (
    <Avatar
      className="moku-avatar"
      name={person.displayName}
      src={person.avatarUrl ?? undefined}
      size={size}
    />
  );
}
