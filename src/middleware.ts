import type { NextRequest } from "next/server";
import { refreshAuth } from "@/lib/moku/server/auth";

export function middleware(request: NextRequest) {
  return refreshAuth(request);
}

export const config = {
  matcher: ["/feed/:path*", "/focus/:path*", "/discover/:path*", "/profile/:path*",
    "/inbox/:path*", "/posts/:path*", "/u/:path*", "/onboarding/:path*"],
};
