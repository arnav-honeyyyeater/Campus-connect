import { CleanupRegistry } from "../lib/cleanup.mjs";
import { assert, assertEqual, assertNoHorizontalOverflow, skipTest } from "../lib/assertions.mjs";

async function snapshotNote(client, judgeKey) {
  const judge = await client.ensureJudge(judgeKey);
  const res = await client.apiAs(judgeKey, "/api/notes");
  return res.data.items.find((item) => item.author.id === judge.userId) ?? null;
}

export const tests = [
  {
    id: "T2-F6-01",
    tier: 2,
    feature: 6,
    name: "61-char note rejection vs 60-char acceptance",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      const prev = await snapshotNote(ctx.client, "C");
      cleanup.trackNote(ctx.client, "C", prev);

      try {
        const badRes = await ctx.client.apiAs("C", "/api/notes", {
          method: "PUT",
          jsonBody: { text: "🌿".repeat(61) },
        });
        assertEqual(badRes.status, 400, "61-codepoint note rejected 400");
        assertEqual(badRes.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");

        const exact60 = "🌿".repeat(60);
        const okRes = await ctx.client.apiAs("C", "/api/notes", {
          method: "PUT",
          jsonBody: { text: exact60 },
        });
        assertEqual(okRes.status, 200, "Exact 60-codepoint note accepted 200");
        assertEqual([...okRes.data.note.text].length, 60, "60 codepoints preserved");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F6-02",
    tier: 2,
    feature: 6,
    name: "Empty/whitespace note save & todaySeconds === 0",
    async run(ctx) {
      const study = await ctx.client.apiAs("C", "/api/study");
      if (study.data.todaySeconds > 0) {
        skipTest("SKIPPED_JUDGE_HAS_EXISTING_TODAY_HOURS", "JUDGE_C already has todaySeconds > 0");
      }

      const cleanup = new CleanupRegistry();
      const prev = await snapshotNote(ctx.client, "C");
      cleanup.trackNote(ctx.client, "C", prev);
      const judgeC = await ctx.client.ensureJudge("C");

      try {
        const putRes = await ctx.client.apiAs("C", "/api/notes", {
          method: "PUT",
          jsonBody: { text: "   " },
        });
        assertEqual(putRes.status, 200, "Empty/whitespace PUT note succeeds");
        assertEqual(putRes.data.note.text, null, "text stored as null");
        assertEqual(putRes.data.note.hasNote, true, "hasNote is true");

        const list1 = await ctx.client.apiAs("C", "/api/notes");
        const entry1 = list1.data.items.find((i) => i.author.id === judgeC.userId);
        assert(entry1 && entry1.todaySeconds === 0, "Appears in NotesRow with 0m today");

        const delRes = await ctx.client.apiAs("C", "/api/notes", { method: "DELETE" });
        assertEqual(delRes.status, 200, "DELETE /api/notes");

        const list2 = await ctx.client.apiAs("C", "/api/notes");
        const entry2 = list2.data.items.find((i) => i.author.id === judgeC.userId);
        assert(!entry2, "Disappears from NotesRow after DELETE when todaySeconds === 0");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F6-03",
    tier: 2,
    feature: 6,
    name: "24-hour note expiry hides note",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to backdate notes.expires_at");
      }
      const cleanup = new CleanupRegistry();
      const prev = await snapshotNote(ctx.client, "C");
      cleanup.trackNote(ctx.client, "C", prev);
      const judgeC = await ctx.client.ensureJudge("C");

      try {
        const marker = `Expiring ${ctx.runId.slice(0, 6)}`;
        await ctx.client.apiAs("C", "/api/notes", {
          method: "PUT",
          jsonBody: { text: marker },
        });
        await ctx.dbHelper.backdateNoteExpiry(judgeC.userId, 5);

        const listRes = await ctx.client.apiAs("C", "/api/notes");
        const entry = listRes.data.items.find((i) => i.author.id === judgeC.userId);
        if (entry) {
          assertEqual(entry.hasNote, false, "Expired note has hasNote=false");
          assertEqual(entry.text, null, "Expired note text hidden");
        }
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F6-04",
    tier: 2,
    feature: 6,
    name: "Midnight Asia/Kolkata hours reset",
    async run(ctx) {
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to seed yesterday IST session");
      }
      const study = await ctx.client.apiAs("C", "/api/study");
      if (study.data.todaySeconds > 0) {
        skipTest("SKIPPED_JUDGE_HAS_EXISTING_TODAY_HOURS", "JUDGE_C already has todaySeconds > 0");
      }

      const cleanup = new CleanupRegistry();
      try {
        const prev = await snapshotNote(ctx.client, "C");
        cleanup.trackNote(ctx.client, "C", prev);
        const judgeC = await ctx.client.ensureJudge("C");

        const yesterdayIso = new Date(Date.now() - 24 * 3600_000).toISOString();
        const ySession = await ctx.dbHelper.insertSyntheticCompletedSession(judgeC.userId, {
          mode: "25/5",
          completedAtIso: yesterdayIso,
        });
        cleanup.trackSyntheticSession(ctx.dbHelper, ySession.id);

        const activeText = `Carryover ${ctx.runId.slice(0, 6)}`;
        await ctx.client.apiAs("C", "/api/notes", {
          method: "PUT",
          jsonBody: { text: activeText },
        });

        const listRes = await ctx.client.apiAs("C", "/api/notes");
        const entry = listRes.data.items.find((i) => i.author.id === judgeC.userId);
        assert(entry, "Note entry present");
        assertEqual(entry.todaySeconds, 0, "Yesterday IST session resets to 0s today");
        assertEqual(entry.text, activeText, "Unexpired 24h note text retained across IST midnight");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F6-05",
    tier: 2,
    feature: 6,
    name: "Long unbroken 60-char note text layout",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const prev = await snapshotNote(ctx.client, "A");
        cleanup.trackNote(ctx.client, "A", prev);

        const unbroken = "W".repeat(60);
        await ctx.client.apiAs("A", "/api/notes", {
          method: "PUT",
          jsonBody: { text: unbroken },
        });

        context = await ctx.client.newJudgeContext("A", { viewport: { width: 320, height: 720 } });
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        await page.locator("ul.moku-note-strip li.moku-note-item", { hasText: unbroken }).waitFor();
        await assertNoHorizontalOverflow(page, "NotesRow 60-char unbroken at 320px");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
