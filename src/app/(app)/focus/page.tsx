import { FocusView } from "@/components/moku/focus-view";
import { getUser } from "@/lib/moku/server/auth";

export default async function FocusPage() {
  const user = await getUser();
  return <FocusView userId={user?.id} />;
}
