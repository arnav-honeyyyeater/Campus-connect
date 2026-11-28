import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeRequest, withEnv } from "./helpers";

const rpcMock = vi.fn();
const redisEvalMock = vi.fn();
const redisConstructorMock = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/moku/server/db", () => ({
  rpc: (...args: unknown[]) => rpcMock(...args),
}));
vi.mock("@upstash/redis", () => ({
  Redis: class MockRedis {
    constructor(config: unknown) {
      redisConstructorMock(config);
    }
    eval(...args: unknown[]) {
      return redisEvalMock(...args);
    }
  },
}));

describe("rate-limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("fails closed with 503 when RATE_LIMIT_HMAC_SECRET is missing", async () => {
    await withEnv(
      {
        RATE_LIMIT_HMAC_SECRET: undefined,
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      },
      async () => {
        const { limit } = await import("@/lib/moku/server/rate-limit");
        await expect(
          limit(makeRequest("/api/feed"), "read", "user-1"),
        ).rejects.toMatchObject({
          status: 503,
          code: "RATE_LIMIT_UNAVAILABLE",
        });
      },
    );
  });

  it("fails closed with 503 when Upstash env vars are mismatched", async () => {
    for (const env of [
      {
        RATE_LIMIT_HMAC_SECRET: "secret-key",
        UPSTASH_REDIS_REST_URL: "https://redis.example.test",
        UPSTASH_REDIS_REST_TOKEN: undefined,
      },
      {
        RATE_LIMIT_HMAC_SECRET: "secret-key",
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: "token-only",
      },
    ]) {
      await withEnv(env, async () => {
        const { limit } = await import("@/lib/moku/server/rate-limit");
        await expect(
          limit(makeRequest("/api/feed"), "read"),
        ).rejects.toMatchObject({
          status: 503,
          code: "RATE_LIMIT_UNAVAILABLE",
        });
      });
    }
  });

  it("uses Postgres moku_rate_limit fallback with HMAC keys and first forwarded IP", async () => {
    const secret = "test-hmac-secret";
    rpcMock.mockResolvedValueOnce({ retryMs: 0 });

    await withEnv(
      {
        RATE_LIMIT_HMAC_SECRET: secret,
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      },
      async () => {
        const { limit } = await import("@/lib/moku/server/rate-limit");
        const req = makeRequest("/api/feed", {
          headers: {
            "x-vercel-forwarded-for": "203.0.113.10, 10.0.0.1",
          },
        });
        await expect(limit(req, "auth", "judge@moku.test")).resolves.toBeUndefined();
      },
    );

    const expectedIp = createHmac("sha256", secret)
      .update("203.0.113.10")
      .digest("hex");
    const expectedUser = createHmac("sha256", secret)
      .update("judge@moku.test")
      .digest("hex");

    expect(rpcMock).toHaveBeenCalledWith("moku_rate_limit", {
      p_keys: [
        `moku:{limits}:auth:ip:${expectedIp}`,
        `moku:{limits}:auth:user:${expectedUser}`,
      ],
      p_limits: [80, 8],
      p_window_ms: 600_000,
    });
  });

  it("falls back to 'unknown' IP and throws 429 with Retry-After when retryMs > 0", async () => {
    const secret = "test-hmac-secret";
    rpcMock.mockResolvedValueOnce({ retryMs: 1201 });

    await withEnv(
      {
        RATE_LIMIT_HMAC_SECRET: secret,
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      },
      async () => {
        const { HttpError } = await import("@/lib/moku/server/http");
        const { limit } = await import("@/lib/moku/server/rate-limit");
        let caught: unknown;
        try {
          await limit(makeRequest("/api/feed"), "image");
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(HttpError);
        expect(caught).toMatchObject({
          status: 429,
          code: "RATE_LIMITED",
          retryAfter: 2,
        });
      },
    );

    const unknownIp = createHmac("sha256", secret).update("unknown").digest("hex");
    expect(rpcMock).toHaveBeenCalledWith("moku_rate_limit", {
      p_keys: [`moku:{limits}:image:ip:${unknownIp}`],
      p_limits: [60],
      p_window_ms: 60_000,
    });
  });

  it("uses Upstash Redis rolling script when both Upstash env vars are set and fails closed on invalid output", async () => {
    const secret = "redis-secret";
    redisEvalMock.mockResolvedValueOnce(0);

    await withEnv(
      {
        RATE_LIMIT_HMAC_SECRET: secret,
        UPSTASH_REDIS_REST_URL: "https://upstash.example.test",
        UPSTASH_REDIS_REST_TOKEN: "upstash-token",
      },
      async () => {
        const { limit } = await import("@/lib/moku/server/rate-limit");
        await limit(makeRequest("/api/dm"), "dm-write", "user-42");
        expect(redisConstructorMock).toHaveBeenCalledTimes(1);
        expect(redisEvalMock).toHaveBeenCalledTimes(1);
        const [, keys, args] = redisEvalMock.mock.calls[0] as [
          string,
          string[],
          unknown[],
        ];
        expect(keys).toHaveLength(2);
        expect(keys[0]).toContain("moku:{limits}:dm-write:ip:");
        expect(keys[1]).toContain("moku:{limits}:dm-write:user:");
        expect(args[0]).toBe(60_000);
        expect(typeof args[1]).toBe("string");
        expect(args.slice(2)).toEqual([500, 60]);

        // Non-numeric response fails closed with 503
        redisEvalMock.mockResolvedValueOnce("bad");
        await expect(
          limit(makeRequest("/api/dm"), "dm-write", "user-42"),
        ).rejects.toMatchObject({
          status: 503,
          code: "RATE_LIMIT_UNAVAILABLE",
        });

        // Thrown Redis error fails closed with 503
        redisEvalMock.mockRejectedValueOnce(new Error("timeout"));
        await expect(
          limit(makeRequest("/api/dm"), "dm-write", "user-42"),
        ).rejects.toMatchObject({
          status: 503,
          code: "RATE_LIMIT_UNAVAILABLE",
        });
      },
    );
  });
});
