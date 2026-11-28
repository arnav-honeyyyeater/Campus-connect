import { CleanupRegistry, trackTodayStudyCard } from "../lib/cleanup.mjs";
import { assert, assertEqual, assertIncludes, skipTest } from "../lib/assertions.mjs";

async function ensureCompletedSessionIfNeeded(ctx, cleanup, judgeKey = "A") {
  const judge = await ctx.client.ensureJudge(judgeKey);
  const stateRes = await ctx.client.apiAs(judgeKey, "/api/study");
  assertEqual(stateRes.status, 200, "GET /api/study");
  const { todaySeconds, istDate } = stateRes.data;
  if (todaySeconds === 0 && !ctx.dbHelper.isAvailable()) {
    skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to complete a focus session");
  }
  await trackTodayStudyCard(ctx, cleanup, judgeKey, istDate);
  if (todaySeconds > 0) {
    return { judge, todaySeconds, istDate, seeded: false };
  }
  const row = await ctx.dbHelper.insertSyntheticCompletedSession(judge.userId, {
    mode: "25/5",
    topic: `Study block [e2e:${ctx.runId}]`,
  });
  cleanup.trackSyntheticSession(ctx.dbHelper, row.id);
  const updated = await ctx.client.apiAs(judgeKey, "/api/study");
  return { judge, todaySeconds: updated.data.todaySeconds, istDate, seeded: true };
}

export const tests = [
  {
    id: "T1-F4-01",
    tier: 1,
    feature: 4,
    name: "First share of today's IST study hours",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const { todaySeconds, istDate } = await ensureCompletedSessionIfNeeded(ctx, cleanup, "A");
        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/focus`, { waitUntil: "networkidle" });

        const shareBtn = page.locator("form.moku-daily-form button[type='submit']");
        assert(await shareBtn.isEnabled(), "Share today's hours button must be enabled");

        const [cardRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/study/card") && r.request().method() === "POST"),
          shareBtn.click(),
        ]);
        assertEqual(cardRes.status(), 200, "POST /api/study/card status");
        const { post } = await cardRes.json();
        assertEqual(post.kind, "study_card", "post.kind");
        assertEqual(post.studySeconds, todaySeconds, "post.studySeconds matches DB todaySeconds");
        assert(post.studySessionCount >= 1, "studySessionCount >= 1");
        assertEqual(post.istDate, istDate, "post.istDate matches Asia/Kolkata date");

        await page.locator(`a[href='/posts/${post.id}']`, { hasText: "View your card" }).waitFor();
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F4-02",
    tier: 1,
    feature: 4,
    name: "Optional card label display & update",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        await ensureCompletedSessionIfNeeded(ctx, cleanup, "A");
        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/focus`, { waitUntil: "networkidle" });

        const labelText = `System Design Prep [e2e:${ctx.runId}]`;
        await page.locator("form.moku-daily-form input").fill(labelText);

        const [cardRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/study/card") && r.request().method() === "POST"),
          page.locator("form.moku-daily-form button[type='submit']").click(),
        ]);
        assertEqual(cardRes.status(), 200, "POST /api/study/card with label");
        const { post } = await cardRes.json();
        assertEqual(post.studyLabel, labelText, "studyLabel saved");

        await page.goto(`${ctx.baseUrl}/posts/${encodeURIComponent(post.id)}`, { waitUntil: "networkidle" });
        assertIncludes((await page.locator(".moku-hours-card").textContent()) || "", labelText, "card label rendered");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F4-03",
    tier: 1,
    feature: 4,
    name: "Refresh updates existing card without duplicating",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to add a 2nd focus block");
      }
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const { judge, istDate } = await ensureCompletedSessionIfNeeded(ctx, cleanup, "A");

        const firstRes = await ctx.client.apiAs("A", "/api/study/card", {
          method: "POST",
          jsonBody: { label: `First block [e2e:${ctx.runId}]` },
        });
        assertEqual(firstRes.status, 200, "Initial study card share");
        const card1 = firstRes.data.post;

        const block2 = await ctx.dbHelper.insertSyntheticCompletedSession(judge.userId, {
          mode: "25/5",
          topic: `Second block [e2e:${ctx.runId}]`,
        });
        cleanup.trackSyntheticSession(ctx.dbHelper, block2.id);

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/focus`, { waitUntil: "networkidle" });

        const [refreshRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/study/card") && r.request().method() === "POST"),
          page.locator("form.moku-daily-form button[type='submit']").click(),
        ]);
        assertEqual(refreshRes.status(), 200, "Refresh study card");
        const card2 = (await refreshRes.json()).post;
        assertEqual(card2.id, card1.id, "Refreshed card keeps exact same post ID");
        assertEqual(card2.studySeconds, card1.studySeconds + 1500, "studySeconds increased by 1500");
        assertEqual(card2.studySessionCount, card1.studySessionCount + 1, "studySessionCount incremented by 1");

        const feedRes = await ctx.client.apiAs("A", "/api/feed?limit=50");
        assertEqual(feedRes.status, 200, "GET /api/feed");
        const matchingCards = feedRes.data.items.filter(
          (item) => item.kind === "study_card" && item.author.id === judge.userId && item.istDate === istDate,
        );
        assertEqual(matchingCards.length, 1, "Exactly one study_card per author per IST day in feed");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F4-04",
    tier: 1,
    feature: 4,
    name: "Refresh preserves hearts, comments & feed position",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to complete another session");
      }
      const cleanup = new CleanupRegistry();
      try {
        const { judge } = await ensureCompletedSessionIfNeeded(ctx, cleanup, "A");

        const firstRes = await ctx.client.apiAs("A", "/api/study/card", {
          method: "POST",
          jsonBody: { label: `Preserve test [e2e:${ctx.runId}]` },
        });
        assertEqual(firstRes.status, 200, "Share study card");
        const card = firstRes.data.post;

        const beforeHeart = await ctx.client.apiAs("B", `/api/feed/${card.id}`);
        assertEqual(beforeHeart.status, 200, "GET card as B before heart");
        const wasHearted = Boolean(beforeHeart.data?.post?.hearted);
        const heartRes = await ctx.client.apiAs("B", `/api/feed/${card.id}/heart`, { method: "PUT" });
        assertEqual(heartRes.status, 200, "Judge B hearts card");
        if (!wasHearted) {
          cleanup.trackHeart(ctx.client, "B", card.id);
        }

        const commentRes = await ctx.client.apiAs("B", `/api/feed/${card.id}/comments`, {
          method: "POST",
          jsonBody: { text: `Great pace [e2e:${ctx.runId}]` },
        });
        assertEqual(commentRes.status, 201, "Judge B comments on card");
        cleanup.trackComment(ctx.client, "B", card.id, commentRes.data.comment.id);

        const newerPostRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Newer post above card [e2e:${ctx.runId}]` },
        });
        assertEqual(newerPostRes.status, 201, "Newer post created above card");
        const newerId = newerPostRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", newerId);

        const block2 = await ctx.dbHelper.insertSyntheticCompletedSession(judge.userId, { mode: "25/5" });
        cleanup.trackSyntheticSession(ctx.dbHelper, block2.id);

        const refreshRes = await ctx.client.apiAs("A", "/api/study/card", { method: "POST", jsonBody: {} });
        assertEqual(refreshRes.status, 200, "Refresh study card");
        const refreshed = refreshRes.data.post;
        assertEqual(refreshed.id, card.id, "Same card ID after refresh");
        assertEqual(refreshed.createdAt, card.createdAt, "Original createdAt preserved");
        assert(refreshed.heartCount >= 1, "Heart count preserved");
        assert(refreshed.commentCount >= 1, "Comment count preserved");

        const feedRes = await ctx.client.apiAs("A", "/api/feed?limit=50");
        const ids = feedRes.data.items.map((item) => item.id);
        assert(ids.indexOf(newerId) < ids.indexOf(card.id), "Refreshed study card remains below newer post");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F4-05",
    tier: 1,
    feature: 4,
    name: "Card link visible in Feed & direct post URL",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        await ensureCompletedSessionIfNeeded(ctx, cleanup, "A");

        const res = await ctx.client.apiAs("A", "/api/study/card", {
          method: "POST",
          jsonBody: { label: `Summary view [e2e:${ctx.runId}]` },
        });
        assertEqual(res.status, 200, "Share card for display parity check");
        const card = res.data.post;

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        const feedCard = page.locator(`article.moku-post:has(a[href='/posts/${card.id}']) .moku-hours-card`).first();
        await feedCard.waitFor();
        const feedCardText = (await feedCard.textContent()) || "";
        assertIncludes(feedCardText, card.istDate, "istDate rendered in feed");

        await page.goto(`${ctx.baseUrl}/posts/${encodeURIComponent(card.id)}`, { waitUntil: "networkidle" });
        const detailText = (await page.locator(".moku-hours-card").textContent()) || "";
        assertEqual(detailText.trim(), feedCardText.trim(), "Feed and /posts/[id] render identical card summary");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
