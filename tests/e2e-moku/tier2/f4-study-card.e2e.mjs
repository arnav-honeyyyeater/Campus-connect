import { randomUUID } from "node:crypto";
import { CleanupRegistry, trackTodayStudyCard } from "../lib/cleanup.mjs";
import { yesterdayIstDate } from "../lib/db-helper.mjs";
import { assert, assertEqual, skipTest } from "../lib/assertions.mjs";

async function ensureCompletedForC(ctx, cleanup) {
  const judgeC = await ctx.client.ensureJudge("C");
  const state = await ctx.client.apiAs("C", "/api/study");
  assertEqual(state.status, 200, "GET /api/study");
  const { todaySeconds, istDate } = state.data;
  if (todaySeconds === 0 && !ctx.dbHelper.isAvailable()) {
    skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to seed completed block");
  }
  await trackTodayStudyCard(ctx, cleanup, "C", istDate);
  if (todaySeconds > 0) return { judge: judgeC, istDate };
  const row = await ctx.dbHelper.insertSyntheticCompletedSession(judgeC.userId, { mode: "25/5" });
  cleanup.trackSyntheticSession(ctx.dbHelper, row.id);
  return { judge: judgeC, istDate };
}

export const tests = [
  {
    id: "T2-F4-01",
    tier: 2,
    feature: 4,
    name: "Share refused with 0 completed IST blocks",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        cleanup.trackActiveStudySession(ctx.client, "C");

        const studyRes = await ctx.client.apiAs("C", "/api/study");
        if (studyRes.data.todaySeconds > 0) {
          skipTest("SKIPPED_JUDGE_HAS_EXISTING_TODAY_HOURS", "JUDGE_C already has completed hours today");
        }

        const startRes = await ctx.client.apiAs("C", "/api/study", {
          method: "POST",
          jsonBody: { action: "start", mode: "25/5", topic: "Cancel early", requestId: randomUUID() },
        });
        assertEqual(startRes.status, 200, "Start session for cancel check");
        await ctx.client.apiAs("C", "/api/study", {
          method: "POST",
          jsonBody: { action: "end", sessionId: startRes.data.session.id, revision: startRes.data.session.revision },
        });

        const cardRes = await ctx.client.apiAs("C", "/api/study/card", { method: "POST", jsonBody: {} });
        assertEqual(cardRes.status, 409, "POST /api/study/card with 0s returns 409");
        assertEqual(cardRes.data?.error?.code, "NO_STUDY_TIME", "NO_STUDY_TIME");

        context = await ctx.client.newJudgeContext("C");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/focus`, { waitUntil: "networkidle" });
        const shareBtn = page.locator("form.moku-daily-form button[type='submit']");
        assert(await shareBtn.isDisabled(), "Share today's hours button disabled when todaySeconds === 0");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F4-02",
    tier: 2,
    feature: 4,
    name: "Label > 60 chars vs exact 60 chars",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        await ensureCompletedForC(ctx, cleanup);
        const badRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: { label: "L".repeat(61) },
        });
        assertEqual(badRes.status, 400, "61-char label rejected 400");
        assertEqual(badRes.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");

        const exactLabel = "L".repeat(60);
        const okRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: { label: exactLabel },
        });
        assertEqual(okRes.status, 200, "Exact 60-char label accepted 200");
        assertEqual(okRes.data.post.studyLabel, exactLabel, "60-char label saved");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F4-03",
    tier: 2,
    feature: 4,
    name: "Omitted label preserves vs empty string clears",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        await ensureCompletedForC(ctx, cleanup);
        const setRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: { label: "Algebra" },
        });
        assertEqual(setRes.status, 200, "Set Algebra label");
        assertEqual(setRes.data.post.studyLabel, "Algebra", "Algebra saved");

        const omittedRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: {},
        });
        assertEqual(omittedRes.status, 200, "Omitted label refresh");
        assertEqual(omittedRes.data.post.studyLabel, "Algebra", "Omitted label preserves existing label");

        const clearedRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: { label: "" },
        });
        assertEqual(clearedRes.status, 200, "Empty string label refresh");
        assertEqual(clearedRes.data.post.studyLabel, null, "Empty string clears studyLabel to null");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F4-04",
    tier: 2,
    feature: 4,
    name: "Concurrent / double-click share uniqueness",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        const { judge, istDate } = await ensureCompletedForC(ctx, cleanup);
        const [r1, r2] = await Promise.all([
          ctx.client.apiAs("C", "/api/study/card", { method: "POST", jsonBody: { label: "Concurrent A" } }),
          ctx.client.apiAs("C", "/api/study/card", { method: "POST", jsonBody: { label: "Concurrent B" } }),
        ]);
        assertEqual(r1.status, 200, "Concurrent call 1 succeeded");
        assertEqual(r2.status, 200, "Concurrent call 2 succeeded");
        assertEqual(r1.data.post.id, r2.data.post.id, "Both concurrent calls return exact same post.id");

        const feedRes = await ctx.client.apiAs("C", "/api/feed?limit=50");
        const matches = feedRes.data.items.filter(
          (item) => item.kind === "study_card" && item.author.id === judge.userId && item.istDate === istDate,
        );
        assertEqual(matches.length, 1, "Zero duplicate study_cards in feed");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F4-05",
    tier: 2,
    feature: 4,
    name: "IST day boundary creates new card for new IST day",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to seed yesterday IST card");
      }
      const cleanup = new CleanupRegistry();
      try {
        const judge = await ctx.client.ensureJudge("C");
        const yDate = yesterdayIstDate();
        const existingY = await ctx.dbHelper.getStudyCardForDay(judge.userId, yDate);
        if (existingY) {
          skipTest("SKIPPED_EXISTING_YESTERDAY_CARD", "JUDGE_C already has a study_card for yesterday IST date");
        }

        await ensureCompletedForC(ctx, cleanup);
        const yCard = await ctx.dbHelper.insertSyntheticStudyCard(judge.userId, {
          istDate: yDate,
          studySeconds: 3000,
          studySessionCount: 1,
          studyLabel: `Yesterday [e2e:${ctx.runId}]`,
          createdAt: new Date(Date.now() - 24 * 3600_000).toISOString(),
        });
        cleanup.trackSyntheticPost(ctx.dbHelper, yCard.id);

        const todayRes = await ctx.client.apiAs("C", "/api/study/card", {
          method: "POST",
          jsonBody: { label: `Today [e2e:${ctx.runId}]` },
        });
        assertEqual(todayRes.status, 200, "Today card share succeeded");
        assert(todayRes.data.post.id !== yCard.id, "Today card receives a new post.id distinct from yesterday card");

        const yCheck = await ctx.client.apiAs("C", `/api/feed/${yCard.id}`);
        assertEqual(yCheck.status, 200, "Yesterday card remains intact");
        assertEqual(yCheck.data.post.studySeconds, 3000, "Yesterday card totals unchanged");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
