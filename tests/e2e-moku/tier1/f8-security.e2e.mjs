import { CleanupRegistry } from "../lib/cleanup.mjs";
import { rawHttp } from "../lib/client.mjs";
import { assert, assertEqual, skipTest } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T1-F8-01",
    tier: 1,
    feature: 8,
    name: "Unauthenticated page redirects & API 401 denial",
    async run(ctx) {
      const context = await ctx.client.newAnonContext();
      try {
        const page = await ctx.client.newPage(context);
        for (const route of ["/feed", "/focus", "/discover", "/profile", "/onboarding"]) {
          await page.goto(`${ctx.baseUrl}${route}`, { waitUntil: "networkidle" });
          assert(page.url().includes("/auth/login"), `Expected unauthenticated ${route} to redirect to /auth/login, got ${page.url()}`);
        }
      } finally {
        await context.close();
      }

      const apiChecks = [
        ["GET", "/api/profile"],
        ["GET", "/api/feed"],
        ["POST", "/api/feed"],
        ["GET", "/api/study"],
        ["POST", "/api/study"],
        ["POST", "/api/study/card"],
        ["GET", "/api/notes"],
        ["PUT", "/api/notes"],
        ["GET", "/api/discover"],
        ["GET", "/api/auth/realtime-token"],
      ];
      for (const [method, endpoint] of apiChecks) {
        const res = await rawHttp(ctx.baseUrl, endpoint, {
          method,
          headers: method !== "GET" ? { origin: ctx.baseUrl, "content-type": "application/json" } : {},
          body: method !== "GET" ? "{}" : undefined,
        });
        assertEqual(res.status, 401, `Unauth ${method} ${endpoint} status`);
        assertEqual(res.data?.error?.code, "SIGNED_OUT", `Unauth ${method} ${endpoint} code`);
      }
    },
  },
  {
    id: "T1-F8-02",
    tier: 1,
    feature: 8,
    name: "Direct Supabase PostgREST app-table & RPC denial",
    async run(ctx) {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
      const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
      if (!supabaseUrl || !publishableKey) {
        skipTest("SKIPPED_MISSING_SUPABASE_PUBLIC_ENV", "NEXT_PUBLIC_SUPABASE_URL or PUBLISHABLE_KEY missing");
      }

      const tokenRes = await ctx.client.apiAs("A", "/api/auth/realtime-token");
      assertEqual(tokenRes.status, 200, "Obtain Judge A JWT for RLS probe");
      const jwt = tokenRes.data.accessToken;

      const tables = [
        "profiles",
        "study_sessions",
        "posts",
        "post_hearts",
        "post_comments",
        "notes",
        "dm_identities",
        "dm_threads",
        "dm_messages",
      ];

      for (const authHeader of [publishableKey, jwt]) {
        for (const table of tables) {
          const res = await rawHttp(supabaseUrl, `/rest/v1/${table}?select=*`, {
            headers: {
              apikey: publishableKey,
              Authorization: `Bearer ${authHeader}`,
            },
          });
          assert(
            res.status === 401 || res.status === 403,
            `Expected 401/403 on direct PostgREST ${table}, got ${res.status}`,
          );
        }

        const rpcRes = await rawHttp(supabaseUrl, "/rest/v1/rpc/moku_feed", {
          method: "POST",
          headers: {
            apikey: publishableKey,
            Authorization: `Bearer ${authHeader}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ p_actor: "00000000-0000-0000-0000-000000000000", p_limit: 5 }),
        });
        assert(
          rpcRes.status === 401 || rpcRes.status === 403,
          `Expected 401/403 on direct PostgREST rpc/moku_feed, got ${rpcRes.status}`,
        );
      }
    },
  },
  {
    id: "T1-F8-03",
    tier: 1,
    feature: 8,
    name: "Same-origin enforcement on mutations",
    async run(ctx) {
      const cookies = await ctx.client.getJudgeCookies("A");

      for (const [method, endpoint, body] of [
        ["POST", "/api/feed", JSON.stringify({ text: "evil" })],
        ["PUT", "/api/notes", JSON.stringify({ text: "evil" })],
      ]) {
        for (const headers of [
          { "content-type": "application/json", origin: "https://evil.example" },
          { "content-type": "application/json" },
        ]) {
          const res = await rawHttp(ctx.baseUrl, endpoint, { method, headers, body, cookies });
          assertEqual(res.status, 403, `Cross/missing origin ${method} ${endpoint}`);
          assertEqual(res.data?.error?.code, "INVALID_ORIGIN", "INVALID_ORIGIN code");
        }
      }

      const rtRes = await rawHttp(ctx.baseUrl, "/api/auth/realtime-token", {
        headers: { "sec-fetch-site": "cross-site" },
        cookies,
      });
      assertEqual(rtRes.status, 403, "Cross-site realtime-token denied");
      assertEqual(rtRes.data?.error?.code, "INVALID_ORIGIN", "realtime-token INVALID_ORIGIN");
    },
  },
  {
    id: "T1-F8-04",
    tier: 1,
    feature: 8,
    name: "Outsider / third-account authorization isolation",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Owner post [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post as A");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        const commentRes = await ctx.client.apiAs("A", `/api/feed/${postId}/comments`, {
          method: "POST",
          jsonBody: { text: `Owner comment [e2e:${ctx.runId}]` },
        });
        assertEqual(commentRes.status, 201, "Create comment as A");
        const commentId = commentRes.data.comment.id;

        const patchByB = await ctx.client.apiAs("B", `/api/feed/${postId}`, {
          method: "PATCH",
          jsonBody: { text: "Hijacked" },
        });
        assertEqual(patchByB.status, 404, "B PATCH A's post returns 404");

        const deleteByB = await ctx.client.apiAs("B", `/api/feed/${postId}`, { method: "DELETE" });
        assertEqual(deleteByB.status, 404, "B DELETE A's post returns 404");

        const deleteCommentByB = await ctx.client.apiAs("B", `/api/feed/${postId}/comments/${commentId}`, {
          method: "DELETE",
        });
        assertEqual(deleteCommentByB.status, 404, "B DELETE A's comment returns 404");

        const stillThere = await ctx.client.apiAs("A", `/api/feed/${postId}`);
        assertEqual(stillThere.status, 200, "Original post intact");
        assertEqual(stillThere.data.post.text, `Owner post [e2e:${ctx.runId}]`, "Original post text unchanged");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F8-05",
    tier: 1,
    feature: 8,
    name: "Strict payload & MIME/content-type validation",
    async run(ctx) {
      const badMime = await ctx.client.apiAs("A", "/api/feed", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        jsonBody: "plain text",
      });
      assertEqual(badMime.status, 415, "text/plain content-type returns 415");
      assertEqual(badMime.data?.error?.code, "UNSUPPORTED_CONTENT_TYPE", "UNSUPPORTED_CONTENT_TYPE");

      const badJson = await ctx.client.apiAs("A", "/api/feed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        jsonBody: "{bad json",
      });
      assertEqual(badJson.status, 400, "malformed JSON returns 400");
      assertEqual(badJson.data?.error?.code, "INVALID_JSON", "INVALID_JSON");

      const badUuid = await ctx.client.apiAs("A", "/api/feed/not-a-uuid");
      assertEqual(badUuid.status, 400, "invalid UUID returns 400");
      assertEqual(badUuid.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
    },
  },
];
