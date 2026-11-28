import { CleanupRegistry } from "../lib/cleanup.mjs";
import {
  buildAnimatedGif,
  buildFakePngText,
  buildImageFormData,
  buildOversizedImage,
} from "../lib/client.mjs";
import { assert, assertEqual, assertIncludes } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T2-F2-01",
    tier: 2,
    feature: 2,
    name: "Username regex & length boundaries",
    async run(ctx) {
      const snap = await ctx.client.refreshJudgeProfile("C");
      assert(snap, "JUDGE_C profile required");
      const cleanup = new CleanupRegistry();
      cleanup.trackProfileSnapshot(ctx.client, "C", snap);

      try {
        for (const bad of ["ab", "a".repeat(25), "bad-name", "user name"]) {
          const res = await ctx.client.apiAs("C", "/api/profile", {
            method: "PATCH",
            jsonBody: { displayName: snap.displayName, username: bad, bio: "", studyTags: [] },
          });
          assertEqual(res.status, 400, `Invalid username "${bad}" rejected`);
          assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT on username");
        }

        const minOk = `c_${ctx.runId.slice(0, 1)}`.toLowerCase();
        const maxOk = (`c_${ctx.runId}_`.padEnd(24, "x")).slice(0, 24).toLowerCase();
        for (const valid of [minOk, maxOk]) {
          const res = await ctx.client.apiAs("C", "/api/profile", {
            method: "PATCH",
            jsonBody: { displayName: snap.displayName, username: valid, bio: "", studyTags: [] },
          });
          assert([200, 409].includes(res.status), `Boundary username "${valid}" handled cleanly (${res.status})`);
        }
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F2-02",
    tier: 2,
    feature: 2,
    name: "Duplicate username collision",
    async run(ctx) {
      const snapA = await ctx.client.refreshJudgeProfile("A");
      const snapB = await ctx.client.refreshJudgeProfile("B");
      assert(snapA && snapB, "A and B profiles required");

      const res = await ctx.client.apiAs("B", "/api/profile", {
        method: "PATCH",
        jsonBody: {
          displayName: snapB.displayName,
          username: snapA.username.toUpperCase(),
          bio: snapB.bio ?? "",
          studyTags: snapB.studyTags ?? [],
        },
      });
      assertEqual(res.status, 409, "Duplicate username returns 409");
      assertEqual(res.data?.error?.code, "USERNAME_TAKEN", "USERNAME_TAKEN");

      const checkB = await ctx.client.apiAs("B", "/api/profile");
      assertEqual(checkB.data.profile.username, snapB.username, "JUDGE_B username unchanged");
    },
  },
  {
    id: "T2-F2-03",
    tier: 2,
    feature: 2,
    name: "Display name, bio & tag length caps",
    async run(ctx) {
      const snap = await ctx.client.refreshJudgeProfile("C");
      assert(snap, "JUDGE_C profile required");
      const cleanup = new CleanupRegistry();
      cleanup.trackProfileSnapshot(ctx.client, "C", snap);

      try {
        const invalidCases = [
          { displayName: "   ", username: snap.username, bio: "", studyTags: [] },
          { displayName: "x".repeat(61), username: snap.username, bio: "", studyTags: [] },
          { displayName: snap.displayName, username: snap.username, bio: "b".repeat(161), studyTags: [] },
          { displayName: snap.displayName, username: snap.username, bio: "", studyTags: Array.from({ length: 9 }, (_, i) => `tag${i}`) },
          { displayName: snap.displayName, username: snap.username, bio: "", studyTags: ["t".repeat(33)] },
        ];
        for (const payload of invalidCases) {
          const res = await ctx.client.apiAs("C", "/api/profile", { method: "PATCH", jsonBody: payload });
          assertEqual(res.status, 400, `Profile boundary payload rejected: ${JSON.stringify(payload).slice(0, 60)}`);
          assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
        }

        const maxRes = await ctx.client.apiAs("C", "/api/profile", {
          method: "PATCH",
          jsonBody: {
            displayName: "D".repeat(60),
            username: snap.username,
            bio: "B".repeat(160),
            studyTags: ["Math", "math", "T".repeat(32), "Physics  101", "OS", "DB", "Net", "AI"],
          },
        });
        assertEqual(maxRes.status, 200, "Exact max caps + case-duplicate tag accepted");
        const savedTags = maxRes.data.profile.studyTags;
        assert(savedTags.includes("Math") && !savedTags.includes("math"), "Case-duplicate tags deduplicated");
        assert(savedTags.includes("Physics 101"), "Extra whitespace collapsed in tags");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F2-04",
    tier: 2,
    feature: 2,
    name: "Avatar invalid MIME, animated image & >3MB",
    async run(ctx) {
      const fakePng = buildImageFormData({
        files: [{ buffer: buildFakePngText(), mimeType: "image/png", filename: "fake.png" }],
      });
      const resFake = await ctx.client.apiAs("C", "/api/profile/avatar", { method: "POST", multipart: fakePng });
      assert([400, 415].includes(resFake.status), `Fake PNG rejected with 400/415, got ${resFake.status}`);

      const animGif = buildImageFormData({
        files: [{ buffer: buildAnimatedGif(), mimeType: "image/webp", filename: "anim.webp" }],
      });
      const resAnim = await ctx.client.apiAs("C", "/api/profile/avatar", { method: "POST", multipart: animGif });
      assertEqual(resAnim.status, 415, "Animated GIF disguised as WebP rejected 415");
      assertEqual(resAnim.data?.error?.code, "INVALID_IMAGE", "INVALID_IMAGE on animated");

      const bigImg = buildImageFormData({
        files: [{ buffer: buildOversizedImage(3_000_001), mimeType: "image/jpeg", filename: "big.jpg" }],
      });
      const resBig = await ctx.client.apiAs("C", "/api/profile/avatar", { method: "POST", multipart: bigImg });
      assertEqual(resBig.status, 413, ">3MB avatar rejected 413");
      assertEqual(resBig.data?.error?.code, "IMAGE_TOO_LARGE", "IMAGE_TOO_LARGE");

      const emptyImg = buildImageFormData({
        files: [{ buffer: Buffer.alloc(0), mimeType: "image/png", filename: "empty.png" }],
      });
      const resEmpty = await ctx.client.apiAs("C", "/api/profile/avatar", { method: "POST", multipart: emptyImg });
      assertEqual(resEmpty.status, 400, "0-byte avatar rejected 400");
    },
  },
  {
    id: "T2-F2-05",
    tier: 2,
    feature: 2,
    name: "Non-existent username & malformed profile ID",
    async run(ctx) {
      const missingRes = await ctx.client.apiAs("A", "/api/profile?username=no_such_user_999");
      assertEqual(missingRes.status, 404, "Missing username returns 404");
      assertEqual(missingRes.data?.error?.code, "NOT_FOUND", "NOT_FOUND");

      const badIdRes = await ctx.client.apiAs("A", "/api/profile?id=not-uuid");
      assertEqual(badIdRes.status, 400, "Malformed profile UUID returns 400");
      assertEqual(badIdRes.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");

      const context = await ctx.client.newJudgeContext("A");
      try {
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/u/no_such_user_999`, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: "Try again" }).waitFor();
        assertIncludes((await page.locator("main").textContent()) || "", "could not be found", "friendly error rendered");
      } finally {
        await context.close();
      }
    },
  },
];
