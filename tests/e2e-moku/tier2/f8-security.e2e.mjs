import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { CleanupRegistry } from "../lib/cleanup.mjs";
import { rawHttp } from "../lib/client.mjs";
import { assert, assertEqual, skipTest } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T2-F8-01",
    tier: 2,
    feature: 8,
    name: "Cross-user Realtime channel RLS denial",
    async run(ctx) {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
      const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
      if (!supabaseUrl || !publishableKey) {
        skipTest("SKIPPED_MISSING_SUPABASE_PUBLIC_ENV", "Supabase URL/publishable key missing");
      }

      const judgeB = await ctx.client.ensureJudge("B");
      const tokenRes = await ctx.client.apiAs("A", "/api/auth/realtime-token");
      assertEqual(tokenRes.status, 200, "Fetch Judge A realtime token");

      const req = createRequire(import.meta.url);
      const { createClient } = req("@supabase/supabase-js");
      const rtClient = createClient(supabaseUrl, publishableKey, {
        accessToken: async () => tokenRes.data.accessToken,
      });

      const cleanup = new CleanupRegistry();
      cleanup.trackActiveStudySession(ctx.client, "B");
      let channel;
      try {
        await rtClient.realtime.setAuth(tokenRes.data.accessToken);
        const events = [];
        const statusResult = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve("TIMEOUT"), 6_000);
          channel = rtClient.channel(`moku:user:${judgeB.userId}`, { config: { private: true } });
          channel
            .on("broadcast", { event: "study:changed" }, (payload) => events.push(payload))
            .subscribe((status) => {
              if (["SUBSCRIBED", "CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
                clearTimeout(timer);
                resolve(status);
              }
            });
        });

        assert(statusResult !== "SUBSCRIBED", `Cross-user private channel must NOT be SUBSCRIBED (got ${statusResult})`);

        // Even if Judge B transitions study session, Judge A receives 0 events
        const sRes = await ctx.client.apiAs("B", "/api/study", {
          method: "POST",
          jsonBody: { action: "start", mode: "25/5", topic: "RLS check", requestId: randomUUID() },
        });
        assertEqual(sRes.status, 200, "Judge B starts study session");
        await new Promise((r) => setTimeout(r, 1_000));
        assertEqual(events.length, 0, "Zero cross-user Realtime events leaked to Judge A");
      } finally {
        if (channel) await rtClient.removeChannel(channel).catch(() => {});
        await rtClient.realtime.disconnect().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F8-02",
    tier: 2,
    feature: 8,
    name: "Oversized JSON body > 32,768 bytes",
    async run(ctx) {
      const cookies = await ctx.client.getJudgeCookies("A");
      const hugePayload = JSON.stringify({ text: "x".repeat(40_000) });
      const res = await rawHttp(ctx.baseUrl, "/api/feed", {
        method: "POST",
        headers: {
          origin: ctx.baseUrl,
          "content-type": "application/json",
        },
        body: hugePayload,
        cookies,
      });
      assertEqual(res.status, 413, "JSON body > 32,768 bytes rejected with 413");
      assertEqual(res.data?.error?.code, "REQUEST_TOO_LARGE", "REQUEST_TOO_LARGE");
    },
  },
  {
    id: "T2-F8-03",
    tier: 2,
    feature: 8,
    name: "Missing/malformed Content-Type & invalid IDs",
    async run(ctx) {
      const cookies = await ctx.client.getJudgeCookies("A");
      const xmlRes = await rawHttp(ctx.baseUrl, "/api/study", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/xml" },
        body: "<study/>",
        cookies,
      });
      assertEqual(xmlRes.status, 415, "application/xml returns 415");
      assertEqual(xmlRes.data?.error?.code, "UNSUPPORTED_CONTENT_TYPE", "UNSUPPORTED_CONTENT_TYPE");

      const badIdsRes = await ctx.client.apiAs("A", "/api/feed/bad-uuid/comments/bad-uuid", {
        method: "DELETE",
      });
      assertEqual(badIdsRes.status, 400, "Invalid UUID params return 400");
      assertEqual(badIdsRes.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
    },
  },
  {
    id: "T2-F8-04",
    tier: 2,
    feature: 8,
    name: "Secret non-leakage in client responses & HTML",
    async run(ctx) {
      const secrets = [
        process.env.SUPABASE_SECRET_KEY,
        process.env.RATE_LIMIT_HMAC_SECRET,
        process.env.JUDGE_A_PASSWORD,
        process.env.JUDGE_B_PASSWORD,
        process.env.JUDGE_C_PASSWORD,
      ].filter((v) => typeof v === "string" && v.length >= 6);

      const context = await ctx.client.newJudgeContext("A");
      try {
        const page = await ctx.client.newPage(context);
        const routes = ["/", "/feed", "/focus", "/discover", "/profile"];
        if (ctx.dmEnabled) routes.push("/inbox");

        for (const route of routes) {
          await page.goto(`${ctx.baseUrl}${route}`, { waitUntil: "networkidle" });
          const html = await page.content();
          for (const secret of secrets) {
            assert(!html.includes(secret), `Secret value leaked in HTML of ${route}`);
          }
        }
      } finally {
        await context.close();
      }

      for (const endpoint of ["/api/profile", "/api/feed", "/api/study", "/api/notes", "/api/discover"]) {
        const res = await ctx.client.apiAs("A", endpoint);
        for (const secret of secrets) {
          assert(!res.text.includes(secret), `Secret value leaked in ${endpoint} JSON`);
        }
      }
    },
  },
  {
    id: "T2-F8-05",
    tier: 2,
    feature: 8,
    stress: true,
    name: "Opt-in image rate limit 429 stress (JUDGE_C only)",
    async run(ctx) {
      if (!ctx.options.includeRateLimitStress) {
        skipTest("SKIPPED_OPT_IN_STRESS", "Pass --include-rate-limit-stress to run 429 burst tests");
      }

      let hit429 = null;
      for (let i = 0; i < 10; i += 1) {
        const form = new FormData();
        form.append("image", new Blob([Buffer.from("not-an-image")], { type: "image/png" }), "bad.png");
        const res = await ctx.client.apiAs("C", "/api/profile/avatar", { method: "POST", multipart: form });
        if (res.status === 429) {
          hit429 = res;
          break;
        }
      }
      assert(hit429 !== null, "Expected 429 RATE_LIMITED within 10 rapid image requests on JUDGE_C");
      assertEqual(hit429.data?.error?.code, "RATE_LIMITED", "RATE_LIMITED code");
      const retryAfter = Number(hit429.headers.get("retry-after"));
      assert(Number.isInteger(retryAfter) && retryAfter > 0, `Expected positive integer Retry-After, got ${retryAfter}`);
    },
  },
  {
    id: "T2-F8-06",
    tier: 2,
    feature: 8,
    stress: true,
    name: "Opt-in auth rate limit 429 stress (synthetic email)",
    async run(ctx) {
      if (!ctx.options.includeRateLimitStress) {
        skipTest("SKIPPED_OPT_IN_STRESS", "Pass --include-rate-limit-stress to run 429 burst tests");
      }
      if (ctx.turnstileEnabled) {
        skipTest("SKIPPED_TURNSTILE_CHALLENGE", "Turnstile blocks unchallenged /api/auth/forgot");
      }

      const syntheticEmail = `e2e-ratelimit-${ctx.runId}-${Date.now()}@example.invalid`;
      let hit429 = null;
      for (let i = 0; i < 10; i += 1) {
        const res = await rawHttp(ctx.baseUrl, "/api/auth/forgot", {
          method: "POST",
          headers: { origin: ctx.baseUrl, "content-type": "application/json" },
          body: JSON.stringify({ email: syntheticEmail }),
        });
        if (res.status === 429) {
          hit429 = res;
          break;
        }
      }
      assert(hit429 !== null, "Expected 429 RATE_LIMITED within 10 rapid /api/auth/forgot requests");
      assertEqual(hit429.data?.error?.code, "RATE_LIMITED", "RATE_LIMITED code");
      const retryAfter = Number(hit429.headers.get("retry-after"));
      assert(Number.isInteger(retryAfter) && retryAfter > 0, `Expected positive integer Retry-After, got ${retryAfter}`);
    },
  },
];
