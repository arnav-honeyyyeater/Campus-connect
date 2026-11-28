import { CleanupRegistry } from "../lib/cleanup.mjs";
import { ensureInboxReady, openAndVerifyThread } from "../lib/client.mjs";
import {
  assert,
  assertDesktopComposerWithinViewport,
  assertEqual,
  assertMatch,
  assertNoPlaintextLeak,
  skipTest,
} from "../lib/assertions.mjs";

async function runInboxGate(ctx, page, judgeKey) {
  try {
    return await ensureInboxReady(ctx, page, judgeKey);
  } catch (error) {
    if (error && typeof error === "object" && "skipReason" in error && error.skipReason) {
      skipTest(error.skipReason, error.message);
    }
    throw error;
  }
}

export const tests = [
  {
    id: "T1-F9-01",
    tier: 1,
    feature: 9,
    name: "DM_ENABLED gate parity across UI & API",
    async run(ctx) {
      const judgeB = await ctx.client.ensureJudge("B");
      const context = await ctx.client.newJudgeContext("A");
      try {
        const page = await ctx.client.newPage(context);
        if (!ctx.dmEnabled) {
          const inboxRes = await page.goto(`${ctx.baseUrl}/inbox`, { waitUntil: "networkidle" });
          assertEqual(inboxRes?.status(), 404, "/inbox returns 404 when DM_ENABLED=false");
          const apiRes = await ctx.client.apiAs("A", "/api/dm?resource=identity");
          assertEqual(apiRes.status, 404, "GET /api/dm returns 404 when DM_ENABLED=false");

          await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
          assertEqual(await page.locator("nav a[href='/inbox']").count(), 0, "Inbox nav link hidden when disabled");

          await page.goto(`${ctx.baseUrl}/u/${encodeURIComponent(judgeB.profile.username)}`, { waitUntil: "networkidle" });
          assertEqual(await page.locator("a[href^='/inbox?to=']").count(), 0, "Message button hidden when disabled");
        } else {
          await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
          assert(await page.locator("aside.moku-sidebar a[href='/inbox']").isVisible(), "Inbox nav link visible when enabled");

          const inboxRes = await page.goto(`${ctx.baseUrl}/inbox`, { waitUntil: "networkidle" });
          assertEqual(inboxRes?.status(), 200, "/inbox loads 200 when enabled");
          const apiRes = await ctx.client.apiAs("A", "/api/dm?resource=identity");
          assertEqual(apiRes.status, 200, "GET /api/dm?resource=identity returns 200");
        }
      } finally {
        await context.close();
      }
    },
  },
  {
    id: "T1-F9-02",
    tier: 1,
    feature: 9,
    name: "P-256 non-extractable key + passphrase backup creation",
    async run(ctx) {
      if (!ctx.dmEnabled) skipTest("SKIPPED_DM_DISABLED", "DM_ENABLED=false");
      if (!ctx.dbHelper.isAvailable()) {
        skipTest("SKIPPED_REQUIRES_TIME_HELPER", "Requires --allow-db-time-helper to cleanly reset & restore JUDGE_C dm_identity");
      }

      const cleanup = new CleanupRegistry();
      let context;
      try {
        const judgeC = await ctx.client.ensureJudge("C");
        const existingRow = await ctx.dbHelper.getDmIdentityRow(judgeC.userId);
        cleanup.register("restore JUDGE_C dm_identity", async () => {
          await ctx.dbHelper.deleteDmIdentityRow(judgeC.userId);
          if (existingRow) await ctx.dbHelper.insertDmIdentityRow(existingRow);
        });

        if (existingRow) {
          await ctx.dbHelper.deleteDmIdentityRow(judgeC.userId);
        }

        context = await ctx.client.newJudgeContext("C");
        const page = await ctx.client.newPage(context);
        let setupPayload = null;
        page.on("request", (req) => {
          if (req.url().endsWith("/api/dm") && req.method() === "POST") {
            const raw = req.postData();
            if (raw && raw.includes("\"setup\"")) {
              setupPayload = JSON.parse(raw);
            }
          }
        });

        await page.goto(`${ctx.baseUrl}/inbox`, { waitUntil: "networkidle" });
        await page.locator("h2#dm-gate-title", { hasText: "Set up encrypted messages" }).waitFor();
        await page.getByRole("button", { name: "Create recovery phrase" }).click();

        const phrase = ((await page.locator("section[aria-labelledby='dm-gate-title'] output").textContent()) || "").trim();
        assertMatch(phrase, /^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/, "8-group base32 recovery phrase");

        await page.getByLabel("I have saved my recovery phrase").check();
        await page.getByRole("button", { name: "Enable Inbox" }).click();
        await page.locator("section[aria-label='Conversations'] h2", { hasText: "Messages" }).waitFor({ timeout: 20_000 });

        assert(setupPayload?.identity, "setup request payload captured");
        assertEqual(setupPayload.identity.backup.iterations, 600000, "PBKDF2 iterations");
        assertEqual(setupPayload.identity.publicKey.length, 87, "raw P-256 base64url publicKey length");
        assert(!JSON.stringify(setupPayload).includes(phrase), "recovery phrase never sent to server");

        const keyAudit = await page.evaluate(async (accountId) => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open("moku-inbox", 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            const record = await new Promise((resolve, reject) => {
              const tx = db.transaction("device", "readonly");
              const r = tx.objectStore("device").get(`identity:${accountId}`);
              r.onsuccess = () => resolve(r.result);
              r.onerror = () => reject(r.error);
            });
            let exportFailed = false;
            try {
              await crypto.subtle.exportKey("pkcs8", record.privateKey);
            } catch {
              exportFailed = true;
            }
            return {
              hasRecord: Boolean(record),
              extractable: record?.privateKey?.extractable,
              exportFailed,
            };
          } finally {
            db.close();
          }
        }, judgeC.userId);

        assert(keyAudit.hasRecord, "IndexedDB moku-inbox record stored");
        assertEqual(keyAudit.extractable, false, "privateKey.extractable must be false");
        assert(keyAudit.exportFailed, "exportKey('pkcs8', privateKey) must reject");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F9-03",
    tier: 1,
    feature: 9,
    name: "Fresh-browser recovery & message history decryption",
    async run(ctx) {
      if (!ctx.dmEnabled) skipTest("SKIPPED_DM_DISABLED", "DM_ENABLED=false");

      const judgeA = await ctx.client.ensureJudge("A");
      const judgeB = await ctx.client.ensureJudge("B");

      const ctxA1 = await ctx.client.newJudgeContext("A");
      const ctxB = await ctx.client.newJudgeContext("B");
      const secretText = `Restore check [e2e:${ctx.runId}]`;
      let phraseA = "";

      try {
        const pageA1 = await ctx.client.newPage(ctxA1);
        const pageB = await ctx.client.newPage(ctxB);
        ({ phrase: phraseA } = await runInboxGate(ctx, pageA1, "A"));
        await runInboxGate(ctx, pageB, "B");

        const { convo: convoA } = await openAndVerifyThread(pageA1, judgeB.profile.username);
        await openAndVerifyThread(pageB, judgeA.profile.username);

        await convoA.locator("#encrypted-message").fill(secretText);
        await convoA.getByRole("button", { name: "Send" }).click();
        await convoA.locator("ol[aria-label='Messages'] li", { hasText: secretText }).waitFor({ timeout: 10_000 });
      } finally {
        await ctxA1.close();
        await ctxB.close();
      }

      // Fresh browser context with zero IndexedDB state
      const freshCtx = await ctx.client.newJudgeContext("A");
      try {
        const freshPage = await ctx.client.newPage(freshCtx);
        ctx.sessionPhrases.set("A", phraseA);
        await freshPage.goto(`${ctx.baseUrl}/inbox`, { waitUntil: "networkidle" });
        await freshPage.locator("h2#dm-gate-title", { hasText: "Unlock your Inbox" }).waitFor();
        await freshPage.getByLabel("Recovery phrase").fill(phraseA);
        await freshPage.getByRole("button", { name: "Unlock Inbox" }).click();
        await freshPage.locator("section[aria-label='Conversations'] h2", { hasText: "Messages" }).waitFor({ timeout: 20_000 });

        const { convo } = await openAndVerifyThread(freshPage, judgeB.profile.username);
        await convo.locator("ol[aria-label='Messages'] li", { hasText: secretText }).waitFor({ timeout: 10_000 });
      } finally {
        await freshCtx.close();
      }
    },
  },
  {
    id: "T1-F9-04",
    tier: 1,
    feature: 9,
    name: "Safety code symmetry, pinning & bidirectional exchange",
    async run(ctx) {
      if (!ctx.dmEnabled) skipTest("SKIPPED_DM_DISABLED", "DM_ENABLED=false");

      const judgeA = await ctx.client.ensureJudge("A");
      const judgeB = await ctx.client.ensureJudge("B");
      const ctxA = await ctx.client.newJudgeContext("A");
      const ctxB = await ctx.client.newJudgeContext("B");
      try {
        const pageA = await ctx.client.newPage(ctxA);
        const pageB = await ctx.client.newPage(ctxB);
        await runInboxGate(ctx, pageA, "A");
        await runInboxGate(ctx, pageB, "B");

        const resA = await openAndVerifyThread(pageA, judgeB.profile.username);
        const resB = await openAndVerifyThread(pageB, judgeA.profile.username);
        assert(resA.safetyCodeText.length > 0, "Safety code present in A");
        assertEqual(resA.safetyCodeText, resB.safetyCodeText, "Safety codes match symmetrically between A and B");

        const msgAtoB = `A->B live [e2e:${ctx.runId}]`;
        const msgBtoA = `B->A reply [e2e:${ctx.runId}]`;

        await resA.convo.locator("#encrypted-message").fill(msgAtoB);
        await resA.convo.getByRole("button", { name: "Send" }).click();
        await resB.convo.locator("ol[aria-label='Messages'] li", { hasText: msgAtoB }).waitFor({ timeout: 15_000 });

        await resB.convo.locator("#encrypted-message").fill(msgBtoA);
        await resB.convo.getByRole("button", { name: "Send" }).click();
        await resA.convo.locator("ol[aria-label='Messages'] li", { hasText: msgBtoA }).waitFor({ timeout: 15_000 });

        await pageA.reload({ waitUntil: "networkidle" });
        const { convo: convoAfter } = await openAndVerifyThread(pageA, judgeB.profile.username);
        await convoAfter.locator("ol[aria-label='Messages'] li", { hasText: msgAtoB }).waitFor();
        await convoAfter.locator("ol[aria-label='Messages'] li", { hasText: msgBtoA }).waitFor();
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
    },
  },
  {
    id: "T1-F9-05",
    tier: 1,
    feature: 9,
    name: "desktopComposerWithinViewport & zero plaintext leakage",
    async run(ctx) {
      if (!ctx.dmEnabled) skipTest("SKIPPED_DM_DISABLED", "DM_ENABLED=false");

      const judgeB = await ctx.client.ensureJudge("B");
      const ctxA = await ctx.client.newJudgeContext("A", { viewport: { width: 1280, height: 800 } });
      const ctxB = await ctx.client.newJudgeContext("B");
      const markerPlaintext = `SecretPlaintextNoLeak_${ctx.runId}`;
      let phraseA = "";

      try {
        const pageA = await ctx.client.newPage(ctxA);
        const pageB = await ctx.client.newPage(ctxB);
        ({ phrase: phraseA } = await runInboxGate(ctx, pageA, "A"));
        await runInboxGate(ctx, pageB, "B");

        const { convo } = await openAndVerifyThread(pageA, judgeB.profile.username);
        await convo.locator("#encrypted-message").fill(markerPlaintext);
        await convo.getByRole("button", { name: "Send" }).click();
        await convo.locator("ol[aria-label='Messages'] li", { hasText: markerPlaintext }).waitFor({ timeout: 10_000 });

        await assertDesktopComposerWithinViewport(pageA, "Inbox 1280x800");
        await pageA.setViewportSize({ width: 1440, height: 900 });
        await assertDesktopComposerWithinViewport(pageA, "Inbox 1440x900");

        assertNoPlaintextLeak(ctx.monitor, [markerPlaintext, phraseA]);
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
    },
  },
];
