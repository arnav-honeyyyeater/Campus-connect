import { CleanupRegistry } from "../lib/cleanup.mjs";
import { buildValidJpeg, buildValidPng, buildValidWebp } from "../lib/client.mjs";
import { assert, assertEqual, assertIncludes } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T1-F3-01",
    tier: 1,
    feature: 3,
    name: "Create text post & newest-first order",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        const p1Text = `First study note [e2e:${ctx.runId}]`;
        const p2Text = `Second study note [e2e:${ctx.runId}]`;

        for (const text of [p1Text, p2Text]) {
          await page.locator("#moku-post-text").fill(text);
          const [res] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/api/feed") && r.request().method() === "POST"),
            page.locator("#moku-composer button[type='submit']").click(),
          ]);
          assertEqual(res.status(), 201, "POST /api/feed status");
          const body = await res.json();
          cleanup.trackPost(ctx.client, "A", body.post?.id);
        }

        const feedTexts = await page.locator("article.moku-post .moku-post-text").allTextContents();
        const idx2 = feedTexts.indexOf(p2Text);
        const idx1 = feedTexts.indexOf(p1Text);
        assert(idx2 !== -1 && idx1 !== -1, "Both created posts must render in /feed");
        assert(idx2 < idx1, `Expected P2 (${idx2}) above P1 (${idx1}) in newest-first feed`);

        await page.reload({ waitUntil: "networkidle" });
        const reloadedTexts = await page.locator("article.moku-post .moku-post-text").allTextContents();
        assert(reloadedTexts.indexOf(p2Text) < reloadedTexts.indexOf(p1Text), "Newest-first order persists across reload");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F3-02",
    tier: 1,
    feature: 3,
    name: "Photo upload (JPEG/PNG/WEBP) & WebP re-encoding",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        const fixtures = [
          { name: "sample.png", mimeType: "image/png", buffer: buildValidPng(24, 24) },
          { name: "sample.jpg", mimeType: "image/jpeg", buffer: buildValidJpeg() },
          { name: "sample.webp", mimeType: "image/webp", buffer: buildValidWebp() },
        ];

        for (const fixture of fixtures) {
          const caption = `Photo ${fixture.name} [e2e:${ctx.runId}]`;
          await page.locator("#moku-post-text").fill(caption);
          await page.locator("#moku-composer input[type='file']").setInputFiles(fixture);
          await page.locator(".moku-composer-image img").waitFor();

          const [res] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/api/feed") && r.request().method() === "POST"),
            page.locator("#moku-composer button[type='submit']").click(),
          ]);
          assertEqual(res.status(), 201, `POST /api/feed (${fixture.name}) status`);
          const { post } = await res.json();
          cleanup.trackPost(ctx.client, "A", post?.id);
          assert(typeof post?.imageUrl === "string" && post.imageUrl.includes("/image"), "post.imageUrl returned");

          const imgEl = page.locator(`img[src='${post.imageUrl}']`);
          await imgEl.waitFor();
          const imgRes = await ctx.client.apiAs("A", post.imageUrl);
          assertEqual(imgRes.status, 200, "GET post image status");
          assertIncludes(imgRes.contentType, "image/webp", "post image re-encoded to WebP");
        }
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F3-03",
    tier: 1,
    feature: 3,
    name: "Heart toggle & count persistence",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let contextB;
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Heart target [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post for heart test");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        contextB = await ctx.client.newJudgeContext("B");
        const page = await ctx.client.newPage(contextB);
        await page.goto(`${ctx.baseUrl}/posts/${encodeURIComponent(postId)}`, { waitUntil: "networkidle" });

        const heartBtn = page.locator("article.moku-post button[aria-pressed]").first();
        assertEqual(await heartBtn.getAttribute("aria-pressed"), "false", "initial aria-pressed");

        const [putRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith(`/api/feed/${postId}/heart`) && r.request().method() === "PUT"),
          heartBtn.click(),
        ]);
        assertEqual(putRes.status(), 200, "PUT heart status");
        assertEqual((await putRes.json()).heartCount, 1, "heartCount after PUT");
        assertEqual(await heartBtn.getAttribute("aria-pressed"), "true", "aria-pressed after heart");

        await page.reload({ waitUntil: "networkidle" });
        const heartBtnAfterReload = page.locator("article.moku-post button[aria-pressed]").first();
        assertEqual(await heartBtnAfterReload.getAttribute("aria-pressed"), "true", "aria-pressed persisted");

        const [delRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith(`/api/feed/${postId}/heart`) && r.request().method() === "DELETE"),
          heartBtnAfterReload.click(),
        ]);
        assertEqual(delRes.status(), 200, "DELETE heart status");
        assertEqual((await delRes.json()).heartCount, 0, "heartCount after DELETE");
      } finally {
        if (contextB) await contextB.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F3-04",
    tier: 1,
    feature: 3,
    name: "Add, display & delete comment",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let contextB;
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Comment target [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post for comment test");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        contextB = await ctx.client.newJudgeContext("B");
        const page = await ctx.client.newPage(contextB);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        const postCard = page.locator("article.moku-post", { hasText: `Comment target [e2e:${ctx.runId}]` }).first();
        await postCard.getByRole("button", { name: /^Comments,/ }).click();

        const commentText = `Nice progress [e2e:${ctx.runId}]`;
        await postCard.locator(".moku-comment-form input").fill(commentText);

        const [commentRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith(`/api/feed/${postId}/comments`) && r.request().method() === "POST"),
          postCard.getByRole("button", { name: "Reply" }).click(),
        ]);
        assertEqual(commentRes.status(), 201, "POST comment status");
        const { comment } = await commentRes.json();
        cleanup.trackComment(ctx.client, "B", postId, comment.id);

        await postCard.locator(".moku-comment", { hasText: commentText }).waitFor();
        await page.reload({ waitUntil: "networkidle" });

        const reloadedCard = page.locator("article.moku-post", { hasText: `Comment target [e2e:${ctx.runId}]` }).first();
        await reloadedCard.getByRole("button", { name: "Comments, 1" }).click();
        await reloadedCard.locator(".moku-comment", { hasText: commentText }).waitFor();

        const delRes = await ctx.client.apiAs("B", `/api/feed/${postId}/comments/${comment.id}`, { method: "DELETE" });
        assertEqual(delRes.status, 200, "DELETE comment via API");
      } finally {
        if (contextB) await contextB.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F3-05",
    tier: 1,
    feature: 3,
    name: "Copy link & direct post detail /posts/[id]",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          jsonBody: { text: `Direct link post [e2e:${ctx.runId}]` },
        });
        assertEqual(postRes.status, 201, "Create post for share link test");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        context = await ctx.client.newJudgeContext("A", {
          permissions: ["clipboard-read", "clipboard-write"],
        });
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });
        const card = page.locator("article.moku-post", { hasText: `Direct link post [e2e:${ctx.runId}]` }).first();
        await card.getByRole("button", { name: "Copy post link" }).click();
        await card.locator("[role='status']", { hasText: "Post link copied." }).waitFor();

        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assertEqual(copied, `${ctx.baseUrl}/posts/${postId}`, "Copied post URL");

        await page.goto(copied, { waitUntil: "networkidle" });
        assertEqual((await page.locator("h1").textContent())?.trim(), "Post", "/posts/[id] h1");
        assertIncludes((await page.locator("article.moku-post").textContent()) || "", `Direct link post [e2e:${ctx.runId}]`, "post text on detail page");
        assert(await page.locator("section.moku-comments").isVisible(), "comments expanded on /posts/[id]");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
  {
    id: "T1-F3-06",
    tier: 1,
    feature: 3,
    name: "Author deletes own post & cleans storage image",
    async run(ctx) {
      const cleanup = new CleanupRegistry();
      let context;
      try {
        const form = new FormData();
        form.append("text", `Delete image post [e2e:${ctx.runId}]`);
        form.append("image", new Blob([buildValidPng(20, 20)], { type: "image/png" }), "del.png");

        const postRes = await ctx.client.apiAs("A", "/api/feed", {
          method: "POST",
          multipart: form,
        });
        assertEqual(postRes.status, 201, "Create photo post for delete test");
        const postId = postRes.data.post.id;
        cleanup.trackPost(ctx.client, "A", postId);

        context = await ctx.client.newJudgeContext("A");
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/feed`, { waitUntil: "networkidle" });

        const card = page.locator("article.moku-post", { hasText: `Delete image post [e2e:${ctx.runId}]` }).first();
        page.once("dialog", async (dialog) => {
          assertEqual(dialog.message(), "Delete this post?", "confirm message");
          await dialog.accept();
        });

        const [delRes] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith(`/api/feed/${postId}`) && r.request().method() === "DELETE"),
          card.getByRole("button", { name: "Delete post" }).click(),
        ]);
        assertEqual(delRes.status(), 200, "DELETE /api/feed/[id] status");

        await card.waitFor({ state: "detached" });
        const checkPost = await ctx.client.apiAs("A", `/api/feed/${postId}`);
        assertEqual(checkPost.status, 404, "GET deleted post returns 404");
        const checkImage = await ctx.client.apiAs("A", `/api/feed/${postId}/image`);
        assertEqual(checkImage.status, 404, "GET deleted post image returns 404");
      } finally {
        if (context) await context.close().catch(() => {});
        const errs = await cleanup.runAll();
        if (errs.length) throw new Error(errs.join("; "));
      }
    },
  },
];
