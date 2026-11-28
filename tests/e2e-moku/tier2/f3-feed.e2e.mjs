import { CleanupRegistry } from "../lib/cleanup.mjs";
import {
  buildCorruptedImage,
  buildFakePngText,
  buildImageFormData,
  buildOversizedImage,
  buildValidPng,
} from "../lib/client.mjs";
import { assert, assertEqual } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T2-F3-01",
    tier: 2,
    feature: 3,
    name: "Empty post & >1000 char post rejection",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        for (const bad of ["", "   ", "🌿".repeat(1001)]) {
          const res = await ctx.client.apiAs("A", "/api/feed", {
            method: "POST",
            jsonBody: { text: bad },
          });
          assertEqual(res.status, 400, `Invalid post length (${[...bad].length}) rejected 400`);
          assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
        }

        const maxBody = `${"🌿".repeat(985)}[${ctx.runId.slice(0, 12)}]`.slice(0, 1000);
        const padded = [...maxBody].length < 1000
          ? maxBody + "a".repeat(1000 - [...maxBody].length)
          : [...maxBody].slice(0, 1000).join("");
        const okRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: padded },
        });
        assertEqual(okRes.status, 201, "Exact 1000-codepoint post accepted 201");
        cleanup.trackPost(ctx.client, "A", okRes.data.post.id);
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F3-02",
    tier: 2,
    feature: 3,
    name: "Media upload rejection boundaries",
    async run(ctx) {
      const bigForm = buildImageFormData({
        text: "too big",
        files: [{ buffer: buildOversizedImage(3_000_001), mimeType: "image/jpeg", filename: "big.jpg" }],
      });
      const bigRes = await ctx.client.apiAs("B", "/api/feed", { method: "POST", multipart: bigForm });
      assertEqual(bigRes.status, 413, ">3MB post photo rejected 413");
      assertEqual(bigRes.data?.error?.code, "IMAGE_TOO_LARGE", "IMAGE_TOO_LARGE");

      const fakeForm = buildImageFormData({
        text: "text file",
        files: [{ buffer: buildFakePngText(), mimeType: "text/plain", filename: "notes.txt" }],
      });
      const fakeRes = await ctx.client.apiAs("B", "/api/feed", { method: "POST", multipart: fakeForm });
      assert([400, 415].includes(fakeRes.status), `Non-image rejected 400/415, got ${fakeRes.status}`);

      const corruptForm = buildImageFormData({
        text: "corrupted",
        files: [{ buffer: buildCorruptedImage(), mimeType: "image/jpeg", filename: "bad.jpg" }],
      });
      const corruptRes = await ctx.client.apiAs("B", "/api/feed", { method: "POST", multipart: corruptForm });
      assertEqual(corruptRes.status, 400, "Corrupted JPEG rejected 400");
      assertEqual(corruptRes.data?.error?.code, "INVALID_IMAGE", "INVALID_IMAGE");

      const twoForm = buildImageFormData({
        text: "two images",
        files: [
          { buffer: buildValidPng(), mimeType: "image/png", filename: "one.png" },
          { buffer: buildValidPng(), mimeType: "image/png", filename: "two.png" },
        ],
      });
      const twoRes = await ctx.client.apiAs("B", "/api/feed", { method: "POST", multipart: twoForm });
      assertEqual(twoRes.status, 400, "2 images in multipart rejected 400");
      assertEqual(twoRes.data?.error?.code, "INVALID_INPUT", "Choose one image error");
    },
  },
  {
    id: "T2-F3-03",
    tier: 2,
    feature: 3,
    name: "Comment length & empty rejection",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Comment boundary [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        for (const bad of ["   ", "c".repeat(501)]) {
          const res = await ctx.client.apiAs("B", `/api/feed/${postId}/comments`, {
            method: "POST",
            jsonBody: { text: bad },
          });
          assertEqual(res.status, 400, "Invalid comment rejected 400");
          assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
        }

        const missingRes = await ctx.client.apiAs("B", "/api/feed/00000000-0000-0000-0000-000000000000/comments", {
          method: "POST",
          jsonBody: { text: "orphan" },
        });
        assertEqual(missingRes.status, 404, "Comment on missing post returns 404");

        const okRes = await ctx.client.apiAs("B", `/api/feed/${postId}/comments`, {
          method: "POST",
          jsonBody: { text: "c".repeat(500) },
        });
        assertEqual(okRes.status, 201, "Exact 500-char comment accepted 201");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F3-04",
    tier: 2,
    feature: 3,
    name: "Feed pagination cursor boundaries",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        for (let i = 0; i < 2; i += 1) {
          const r = await ctx.client.apiAs("A", "/api/feed", {
            method: "POST",
            jsonBody: { text: `Pagination ${i} [e2e:${ctx.runId}]` },
          });
          if (r.status === 201) cleanup.trackPost(ctx.client, "A", r.data.post.id);
        }

        const badCursor = await ctx.client.apiAs("A", "/api/feed?cursor=invalid!!");
        assertEqual(badCursor.status, 400, "Malformed cursor rejected 400");
        assertEqual(badCursor.data?.error?.code, "INVALID_CURSOR", "INVALID_CURSOR");

        for (const badLimit of ["0", "51"]) {
          const res = await ctx.client.apiAs("A", `/api/feed?limit=${badLimit}`);
          assertEqual(res.status, 400, `limit=${badLimit} rejected 400`);
          assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT");
        }

        const page1 = await ctx.client.apiAs("A", "/api/feed?limit=1");
        assertEqual(page1.status, 200, "limit=1 succeeds");
        assertEqual(page1.data.items.length, 1, "limit=1 returns 1 item");
        assert(typeof page1.data.nextCursor === "string" && page1.data.nextCursor.length > 0, "nextCursor returned");
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T2-F3-05",
    tier: 2,
    feature: 3,
    name: "Idempotent heart & invalid post route",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Idempotent heart [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        const put1 = await ctx.client.apiAs("B", `/api/feed/${postId}/heart`, { method: "PUT" });
        const put2 = await ctx.client.apiAs("B", `/api/feed/${postId}/heart`, { method: "PUT" });
        assertEqual(put1.status, 200, "First PUT heart");
        assertEqual(put2.status, 200, "Second PUT heart");
        assertEqual(put2.data.heartCount, 1, "Repeated PUT does not double count");

        const del1 = await ctx.client.apiAs("B", `/api/feed/${postId}/heart`, { method: "DELETE" });
        const del2 = await ctx.client.apiAs("B", `/api/feed/${postId}/heart`, { method: "DELETE" });
        assertEqual(del1.status, 200, "First DELETE heart");
        assertEqual(del2.status, 200, "Second DELETE heart");
        assertEqual(del2.data.heartCount, 0, "Repeated DELETE stays 0");

        const context = await ctx.client.newJudgeContext("A");
        try {
          const page = await ctx.client.newPage(context);
          await page.goto(`${ctx.baseUrl}/posts/00000000-0000-0000-0000-000000000000`, { waitUntil: "networkidle" });
          await page.locator("p.moku-empty", { hasText: "This post is unavailable." }).waitFor();
        } finally {
          await context.close();
        }
      } finally {
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
