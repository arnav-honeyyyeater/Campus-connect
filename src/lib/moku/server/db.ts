import "server-only";

import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { fail } from "./http";

let serviceClient: SupabaseClient | undefined;

export function db() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) fail(503, "BACKEND_UNAVAILABLE", "Moku is still connecting to its database.");
  serviceClient ??= createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return serviceClient;
}

export function checkDatabase(error: PostgrestError | null) {
  if (!error) return;
  if (error.code === "P0002") fail(404, "NOT_FOUND", "This item could not be found.");
  if (error.code === "23505") fail(409, "CONFLICT", "This value is already in use.");
  if (error.code === "42501") fail(403, "FORBIDDEN", "You do not have access to this item.");
  if (error.code === "23503" || error.code === "23514" || error.code === "22023") {
    fail(400, "INVALID_INPUT", "Check the details and try again.");
  }
  console.error("Moku database request failed", error.code);
  fail(503, "BACKEND_UNAVAILABLE", "The database is temporarily unavailable. Try again shortly.");
}

export async function rpc(name: string, input: Record<string, unknown> = {}) {
  const { data, error } = await db().rpc(name, input);
  checkDatabase(error);
  return data;
}
