"use client";

import { useEffect, useRef } from "react";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { request } from "./client";

export function useMokuRealtime(
  topic: string | undefined,
  refresh: () => void,
) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!topic || !url || !key) return;
    let currentAccessToken: string | null = null;
    const client = createClient(url, key, {
      accessToken: async () => currentAccessToken,
    });
    const controller = new AbortController();
    let channel: RealtimeChannel | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    async function connect() {
      try {
        const { accessToken, expiresAt } = await request<{
          accessToken: string;
          expiresAt: number;
        }>("/api/auth/realtime-token", { signal: controller.signal });
        if (controller.signal.aborted) return;
        currentAccessToken = accessToken;
        await client.realtime.setAuth(accessToken);
        if (controller.signal.aborted) return;
        if (!channel && topic) {
          channel = client.channel(topic, { config: { private: true } });
          channel
            .on("broadcast", { event: "study:changed" }, () => latest.current())
            .subscribe((status) => {
              if (status === "SUBSCRIBED" && !controller.signal.aborted)
                latest.current();
            });
        }
        retry = setTimeout(
          () => void connect(),
          Math.max(15_000, expiresAt * 1000 - Date.now() - 60_000),
        );
      } catch {
        if (!controller.signal.aborted)
          retry = setTimeout(() => void connect(), 30_000);
      }
    }

    void connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
      if (channel) void client.removeChannel(channel);
    };
  }, [topic]);
}
