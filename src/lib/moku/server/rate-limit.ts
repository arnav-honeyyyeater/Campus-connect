import "server-only";

import { createHmac, randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import { rpc } from "./db";
import { fail, HttpError } from "./http";

const minute = 60_000;
const budgets = {
  auth: { ip: 80, user: 8, window: 10 * minute },
  read: { ip: 900, user: 180, window: minute },
  write: { ip: 500, user: 60, window: minute },
  image: { ip: 60, user: 8, window: minute },
  "dm-write": { ip: 500, user: 60, window: minute },
};

type Bucket = keyof typeof budgets;
let redis: Redis | undefined;

// Check both rolling windows atomically. A rejected request does not extend either window.
const redisRollingLimit = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[1])
local retry = 0
for i, key in ipairs(KEYS) do
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
  if redis.call('ZCARD', key) >= tonumber(ARGV[i + 2]) then
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    retry = math.max(retry, tonumber(oldest[2]) + window - now)
  end
end
if retry > 0 then return retry end
for _, key in ipairs(KEYS) do
  redis.call('ZADD', key, now, ARGV[2])
  redis.call('PEXPIRE', key, window)
end
return 0
`;

export async function limit(request: Request, bucket: Bucket, userKey?: string) {
  const secret = process.env.RATE_LIMIT_HMAC_SECRET;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!secret || Boolean(url) !== Boolean(token)) {
    fail(503, "RATE_LIMIT_UNAVAILABLE", "Moku is temporarily unable to accept this request.");
  }
  const digest = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const budget = budgets[bucket];
  const keys = [`moku:{limits}:${bucket}:ip:${digest(ip)}`];
  const capacities = [budget.ip];
  if (userKey) {
    keys.push(`moku:{limits}:${bucket}:user:${digest(userKey)}`);
    capacities.push(budget.user);
  }

  let retryMs: unknown;
  try {
    if (url && token) {
      redis ??= new Redis({ url, token, signal: () => AbortSignal.timeout(2_000), retry: false });
      retryMs = await redis.eval(redisRollingLimit, keys, [budget.window, randomUUID(), ...capacities]);
    } else {
      const result = await rpc("moku_rate_limit", { p_keys: keys, p_limits: capacities, p_window_ms: budget.window });
      retryMs = result?.retryMs;
    }
    if (typeof retryMs !== "number" || !Number.isFinite(retryMs)) throw new Error("Unexpected limiter result");
  } catch {
    fail(503, "RATE_LIMIT_UNAVAILABLE", "Moku is temporarily unable to accept this request.");
  }
  if (retryMs > 0) {
    throw new HttpError(429, "RATE_LIMITED", "Too many requests. Try again shortly.", Math.ceil(retryMs / 1000));
  }
}
