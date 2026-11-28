import { randomUUID } from "node:crypto";
import { CleanupRegistry } from "../lib/cleanup.mjs";
import { assert, assertEqual, assertNoHorizontalOverflow, skipTest } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T2-F7-01",
    tier: 2,
    feature: 7,
    name: "1-character search ignored (@, #, a)",
    async run(ctx) {
      const apiRes = await ctx.client.apiAs("A", "/api/discover?q=a");
      assertEqual(apiRes.status, 200, "GET /api/discover?q=a status");
      assertEqual(apiRes.data.items.length, 0, "1-char search returns empty items");

      const context = await ctx.client.newJudgeContext("A");
      try {
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/discover`, { waitUntil: "networkidle" });
        const input = page.locator("#moku-discover-query");

        for (const query of ["a", "@a", "#m"]) {
          await input.fill(query);
          await page.locator("p.moku-empty", { hasText: "Enter at least two characters to search." }).waitFor();
        }
      } finally {
        await context.close();
      }
    },
  },
  {
    id: "T2-F7-02",
    tier: 2,
    feature: 7,
    name: "Leading @ / # stripped & 2-char match",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const snapB = await ctx.client.refreshJudgeProfile("B");
        assert(snapB, "JUDGE_B profile required");
        cleanup.trackProfileSnapshot(ctx.client, "B", snapB);

        const twoCharTag = `z9_${ctx.runId.slice(0, 4)}`;
        await ctx.client.apiAs("B", "/api/profile", {
          method: "PATCH",
          jsonBody: {
            displayName: snapB.displayName,
            username: snapB.username,
            bio: snapB.bio ?? "",
            studyTags: [twoCharTag],
          },
        });

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/discover`, { waitUntil: "networkidle" });
        const input = page.locator("#moku-discover-query");

        const [resUser] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/api/discover?q=${encodeURIComponent(snapB.username.slice(0, 2))}`)),
          input.fill(`@${snapB.username.slice(0, 2)}`),
        ]);
        assertEqual(resUser.status(), 200, "@ prefix stripped and 2-char username queried");
        await page.locator(`li.moku-discover-card a[href='/u/${snapB.username}']`).first().waitFor();

        const [resTag] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/api/discover?q=${encodeURIComponent(twoCharTag.slice(0, 2))}`)),
          input.fill(`#${twoCharTag.slice(0, 2)}`),
        ]);
        assertEqual(resTag.status(), 200, "# prefix stripped and 2-char tag queried");
        await page.locator(`li.moku-discover-card a[href='/u/${snapB.username}']`).first().waitFor();
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F7-03",
    tier: 2,
    feature: 7,
    name: "Zero-match query & >64 char query",
    async run(ctx) {
      const longRes = await ctx.client.apiAs("A", `/api/discover?q=${"a".repeat(65)}`);
      assertEqual(longRes.status, 400, ">64 char discover query returns 400");
      assertEqual(longRes.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");

      const context = await ctx.client.newJudgeContext("A");
      try {
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/discover`, { waitUntil: "networkidle" });
        await page.locator("#moku-discover-query").fill("zzzz_no_match_99");
        await page.locator("p.moku-empty", { hasText: "No people match “zzzz_no_match_99”." }).waitFor();
      } finally {
        await context.close();
      }
    },
  },
  {
    id: "T2-F7-04",
    tier: 2,
    feature: 7,
    name: "Expired focus deadline excluded from live",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to backdate running session deadline");
      }
      const cleanup = new CleanupRegistry();
      try {
        cleanup.trackActiveStudySession(ctx.client, "C");
        const judgeC = await ctx.client.ensureJudge("C");

        const startRes = await ctx.client.apiAs("C", "/api/study", {
          method: "POST",
          jsonBody: { action: "start", mode: "25/5", topic: "Expired live", requestId: randomUUID() },
        });
        assertEqual(startRes.status, 200, "Start C session");
        const sessionId = startRes.data.session.id;
        cleanup.trackSyntheticSession(ctx.dbHelper, sessionId);

        await ctx.dbHelper.backdateRunningSessionDeadline(sessionId, 5);
        const discRes = await ctx.client.apiAs("A", "/api/discover");
        assertEqual(discRes.status, 200, "GET /api/discover");
        const entryC = discRes.data.items.find((item) => item.profile.id === judgeC.userId);
        assert(!entryC?.live, "Expired running focus session must NOT appear as live in discover");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F7-05",
    tier: 2,
    feature: 7,
    name: "320px narrow viewport & long displayName/tag truncation",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const snapC = await ctx.client.refreshJudgeProfile("C");
        assert(snapC, "JUDGE_C profile required");
        cleanup.trackProfileSnapshot(ctx.client, "C", snapC);

        await ctx.client.apiAs("C", "/api/profile", {
          method: "PATCH",
          jsonBody: {
            displayName: "M".repeat(60),
            username: snapC.username,
            bio: "",
            studyTags: ["T".repeat(32)],
          },
        });

        context = await ctx.client.newJudgeContext("A", { viewport: { width: 320, height: 720 } });
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/discover`, { waitUntil: "networkidle" });
        await page.locator(`li.moku-discover-card a[href='/u/${snapC.username}']`).first().waitFor();
        await assertNoHorizontalOverflow(page, "/discover with 60-char unbroken name at 320px");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
