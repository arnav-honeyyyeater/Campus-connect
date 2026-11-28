import { CleanupRegistry } from "../lib/cleanup.mjs";
import { assert, assertEqual, assertIncludes, skipTest } from "../lib/assertions.mjs";

async function snapshotNote(client, judgeKey) {
  const judge = await client.ensureJudge(judgeKey);
  const res = await client.apiAs(judgeKey, "/api/notes");
  assertEqual(res.status, 200, "GET /api/notes");
  return res.data.items.find((item) => item.author.id === judge.userId) ?? null;
}

export const tests = [
  {
    id: "T1-F6-01",
    tier: 1,
    feature: 6,
    name: "Save & display optional text note (<=60 chars)",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const prev = await snapshotNote(ctx.client, "A");
        cleanup.trackNote(ctx.client, "A", prev);

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        await page.locator("section.moku-notes button", { hasText: /Add note|Edit note/ }).click();
        const noteText = `Mock exam ${ctx.runId.slice(0, 6)}`;
        await page.locator("#moku-note-text").fill(noteText);
        assertEqual(
          (await page.locator("#moku-note-count").textContent())?.trim(),
          `${[...noteText].length}/60`,
          "note char counter",
        );

        const [saveRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/notes") && r.request().method() === "PUT"),
          page.getByRole("button", { name: "Save note" }).click(),
        ]);
        assertEqual(saveRes.status(), 200, "PUT /api/notes status");
        await page.locator("section.moku-notes [role='status']", { hasText: "Note saved." }).waitFor();

        const selfItem = page.locator("ul.moku-note-strip li.moku-note-item", { hasText: "You" }).first();
        await selfItem.waitFor();
        assertIncludes((await selfItem.textContent()) || "", noteText, "self note text displayed");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F6-02",
    tier: 1,
    feature: 6,
    name: "Notes row displays today's IST completed focus hours",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const judgeA = await ctx.client.ensureJudge("A");
        const studyBefore = await ctx.client.apiAs("A", "/api/study");
        let totalSeconds = studyBefore.data.todaySeconds;

        if (totalSeconds === 0) {
          if (!ctx.dbHelper.isAvailable()) {
            skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to credit 25m today");
          }
          const synth = await ctx.dbHelper.insertSyntheticCompletedSession(judgeA.userId, { mode: "25/5" });
          cleanup.trackSyntheticSession(ctx.dbHelper, synth.id);
          totalSeconds = 1500;
        }

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        const selfItem = page.locator("ul.moku-note-strip li.moku-note-item", { hasText: "You" }).first();
        await selfItem.waitFor();
        const hoursText = (await selfItem.locator(".moku-note-hours").textContent()) || "";
        assertIncludes(hoursText, "today", "NotesRow renders today focus duration");
        assert(totalSeconds >= 1500, "todaySeconds >= 1500");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F6-03",
    tier: 1,
    feature: 6,
    name: "Edit & remove note text",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const prev = await snapshotNote(ctx.client, "A");
        cleanup.trackNote(ctx.client, "A", prev);

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        await page.locator("section.moku-notes button", { hasText: /Add note|Edit note/ }).click();
        await page.locator("#moku-note-text").fill(`Initial ${ctx.runId.slice(0, 4)}`);
        await page.getByRole("button", { name: "Save note" }).click();
        await page.locator("section.moku-notes [role='status']", { hasText: "Note saved." }).waitFor();

        await page.locator("section.moku-notes button", { hasText: "Edit note" }).click();
        const updatedText = `OS review ${ctx.runId.slice(0, 4)}`;
        await page.locator("#moku-note-text").fill(updatedText);
        await page.getByRole("button", { name: "Save note" }).click();
        await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: updatedText }).waitFor();

        await page.locator("section.moku-notes button", { hasText: "Edit note" }).click();
        const [delRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/notes") && r.request().method() === "DELETE"),
          page.getByRole("button", { name: "Remove note" }).click(),
        ]);
        assertEqual(delRes.status(), 200, "DELETE /api/notes status");
        await page.locator("section.moku-notes [role='status']", { hasText: "Note removed." }).waitFor();
        assertEqual(
          await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: updatedText }).count(),
          0,
          "removed note text disappeared",
        );
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F6-04",
    tier: 1,
    feature: 6,
    name: "Notes row shared identically across Feed & Inbox",
    async run(ctx) {
      if (!ctx.dmEnabled) {
        skipTest("SKIPPED_DM_DISABLED", "DM_ENABLED=false so /inbox is gated 404");
      }
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const prev = await snapshotNote(ctx.client, "A");
        cleanup.trackNote(ctx.client, "A", prev);

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        await page.locator("section.moku-notes button", { hasText: /Add note|Edit note/ }).click();
        const noteText = `Sync note ${ctx.runId.slice(0, 6)}`;
        await page.locator("#moku-note-text").fill(noteText);
        await page.getByRole("button", { name: "Save note" }).click();
        await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: noteText }).waitFor();

        await page.goto(`${ctx.baseUrl}/inbox`, { waitUntil: "networkidle" });
        const inboxNote = page.locator("ul.moku-note-strip li.moku-note-item", { hasText: noteText }).first();
        await inboxNote.waitFor();

        const editedText = `Inbox edit ${ctx.runId.slice(0, 6)}`;
        await page.locator("section.moku-notes button", { hasText: "Edit note" }).click();
        await page.locator("#moku-note-text").fill(editedText);
        await page.getByRole("button", { name: "Save note" }).click();
        await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: editedText }).waitFor();

        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: editedText }).waitFor();
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F6-05",
    tier: 1,
    feature: 6,
    name: "Cross-user visibility & profile deep link",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let contextB;
      try {
        const judgeA = await ctx.client.ensureJudge("A");
        const prev = await snapshotNote(ctx.client, "A");
        cleanup.trackNote(ctx.client, "A", prev);

        const noteText = `Peer visible ${ctx.runId.slice(0, 6)}`;
        const putRes = await ctx.client.apiAs("A", "/api/notes", {
          method: "PUT",
          jsonBody: { text: noteText },
        });
        assertEqual(putRes.status, 200, "Judge A saves note");

        contextB = await ctx.client.newJudgeContext("B");
        const pageB = await ctx.client.newPage(contextB);
        await pageB.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        const item = pageB.locator("ul.moku-note-strip li.moku-note-item", { hasText: noteText }).first();
        await item.waitFor();
        assertIncludes((await item.textContent()) || "", judgeA.profile.displayName, "Judge A displayName in B's NotesRow");

        await item.locator("a").click();
        await pageB.waitForURL(`**/u/${judgeA.profile.username}`);
      } finally {
        if (contextB) await contextB.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
