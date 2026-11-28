import { rawHttp } from "../lib/client.mjs";
import { assert, assertEqual, skipTest } from "../lib/assertions.mjs";

export const tests = [
  {
    id: "T2-F1-01",
    tier: 2,
    feature: 1,
    name: "Invalid email / wrong password",
    async run(ctx) {
      const badEmailRes = await rawHttp(ctx.baseUrl, "/api/auth/login", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "some-password-123" }),
      });
      assertEqual(badEmailRes.status, 400, "Malformed email returns 400");
      assertEqual(badEmailRes.data?.error?.code, "INVALID_INPUT", "Malformed email error code");

      if (ctx.turnstileEnabled) {
        skipTest("SKIPPED_TURNSTILE_CHALLENGE", "Turnstile token required before password verification");
      }

      const judgeC = ctx.client.getJudgeConfig("C");
      const wrongPassRes = await rawHttp(ctx.baseUrl, "/api/auth/login", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: judgeC.email, password: "WrongPassword_999!" }),
      });
      assertEqual(wrongPassRes.status, 401, "Wrong password returns 401");
      assertEqual(wrongPassRes.data?.error?.code, "INVALID_CREDENTIALS", "Wrong password error code");
    },
  },
  {
    id: "T2-F1-02",
    tier: 2,
    feature: 1,
    name: "Non-judge email denied when closed",
    async run(ctx) {
      if (ctx.signupsOpen) {
        skipTest("SKIPPED_SIGNUPS_OPEN", "SIGNUPS_ENABLED is not false on target server");
      }

      const signupRes = await rawHttp(ctx.baseUrl, "/api/auth/signup", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: `stranger-${ctx.runId}@example.invalid`, password: "Password1234!" }),
      });
      assertEqual(signupRes.status, 403, "POST /api/auth/signup closed returns 403");
      assertEqual(signupRes.data?.error?.code, "SIGNUPS_DISABLED", "SIGNUPS_DISABLED on signup");

      const resendRes = await rawHttp(ctx.baseUrl, "/api/auth/resend", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: `stranger-${ctx.runId}@example.invalid` }),
      });
      assertEqual(resendRes.status, 403, "POST /api/auth/resend closed returns 403");
      assertEqual(resendRes.data?.error?.code, "SIGNUPS_DISABLED", "SIGNUPS_DISABLED on resend");

      if (!ctx.turnstileEnabled) {
        const loginRes = await rawHttp(ctx.baseUrl, "/api/auth/login", {
          method: "POST",
          headers: { origin: ctx.baseUrl, "content-type": "application/json" },
          body: JSON.stringify({ email: `stranger-${ctx.runId}@example.invalid`, password: "Password1234!" }),
        });
        assertEqual(loginRes.status, 403, "Non-judge login when closed returns 403");
        assertEqual(loginRes.data?.error?.code, "SIGN_IN_UNAVAILABLE", "SIGN_IN_UNAVAILABLE");
      }
    },
  },
  {
    id: "T2-F1-03",
    tier: 2,
    feature: 1,
    name: "Password > 72 UTF-8 bytes",
    async run(ctx) {
      const over72Ascii = "a".repeat(73);
      const over72Emoji = "🌿".repeat(20); // 20 chars * 4 UTF-8 bytes = 80 bytes

      for (const badPassword of [over72Ascii, over72Emoji]) {
        const res = await rawHttp(ctx.baseUrl, "/api/auth/reset", {
          method: "POST",
          headers: { origin: ctx.baseUrl, "content-type": "application/json" },
          body: JSON.stringify({ tokenHash: "fake-token-hash-for-validation", password: badPassword }),
        });
        assertEqual(res.status, 400, "Password > 72 UTF-8 bytes rejected with 400");
        assertEqual(res.data?.error?.code, "INVALID_INPUT", "INVALID_INPUT on >72 byte password");
      }
    },
  },
  {
    id: "T2-F1-04",
    tier: 2,
    feature: 1,
    name: "Expired/invalid recovery & confirmation tokens",
    async run(ctx) {
      const context = await ctx.client.newAnonContext();
      try {
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/auth/reset`, { waitUntil: "networkidle" });
        await page.locator("a[href='/auth/forgot']", { hasText: "Request a reset link" }).waitFor();
      } finally {
        await context.close();
      }

      const resetRes = await rawHttp(ctx.baseUrl, "/api/auth/reset", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: "invalid-token-hash-value", password: "ValidPassword123!" }),
      });
      assertEqual(resetRes.status, 400, "Invalid recovery token returns 400");
      assertEqual(resetRes.data?.error?.code, "INVALID_RECOVERY", "INVALID_RECOVERY");

      const confirmRes = await rawHttp(ctx.baseUrl, "/api/auth/confirm", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: `confirm-${ctx.runId}@example.invalid`, code: "000000" }),
      });
      assertEqual(confirmRes.status, 400, "Invalid confirmation code returns 400");
      assertEqual(confirmRes.data?.error?.code, "INVALID_CONFIRMATION", "INVALID_CONFIRMATION");
    },
  },
  {
    id: "T2-F1-05",
    tier: 2,
    feature: 1,
    name: "Turnstile missing token enforcement",
    async run(ctx) {
      if (!ctx.turnstileEnabled) {
        skipTest("SKIPPED_TURNSTILE_CHALLENGE", "Turnstile is not enabled on target server");
      }
      const context = await ctx.client.newAnonContext();
      try {
        const page = await ctx.client.newPage(context);
        await page.goto(`${ctx.baseUrl}/auth/login`, { waitUntil: "networkidle" });
        const submitBtn = page.getByRole("button", { name: "Sign in" });
        assert(await submitBtn.isDisabled(), "Submit button stays disabled until Turnstile token arrives");
      } finally {
        await context.close();
      }

      const judgeC = ctx.client.getJudgeConfig("C");
      const apiRes = await rawHttp(ctx.baseUrl, "/api/auth/login", {
        method: "POST",
        headers: { origin: ctx.baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ email: judgeC.email, password: judgeC.password }),
      });
      assertEqual(apiRes.status, 400, "Missing captchaToken returns 400");
      assertEqual(apiRes.data?.error?.code, "CAPTCHA_REQUIRED", "CAPTCHA_REQUIRED");
    },
  },
];
