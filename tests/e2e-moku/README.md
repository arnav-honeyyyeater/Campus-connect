# Moku Opaque-Box 4-Tier E2E Test Suite

Requirement-driven, opaque-box Playwright + HTTP E2E test suite for **Moku** (`108` tests across Tiers 1–4).
Files use `.mjs` / `.e2e.mjs` extensions so `vitest` (`*.{test,spec}.{ts,tsx}`) and `tsc` (`**/*.{ts,tsx}`) never collide, while adhering to `eslint .`.

## Suite Structure

- `run.mjs` — CLI entrypoint, registry validator, and summary reporter.
- `lib/config.mjs` — CLI parser, `.env.judges.local` / `.env.local` loader, Playwright resolver, ephemeral `storageState` dir lifecycle.
- `lib/client.mjs` — Browser launcher (`chrome` with Chromium fallback), per-judge `storageState` cache, raw/origin-aware HTTP client, DM setup/thread helpers, and synthetic PNG/JPEG/WebP/GIF image generators.
- `lib/db-helper.mjs` — Optional `--allow-db-time-helper` service-role REST helper for deterministic timer deadlines, note expiry, IST midnight boundaries, and clean `JUDGE_C` onboarding/DM-identity resets.
- `lib/cleanup.mjs` — LIFO `CleanupRegistry` (`try/finally` deletion of posts, images, comments, hearts, notes, study sessions, and profile restoration).
- `lib/assertions.mjs` — Reusable assertions (viewport overflow, desktop composer fit, `prefers-reduced-motion`, cookie flags, zero DM plaintext leaks, `pageerror` & `5xx` collectors).
- `tier1/` (`46` tests) — Feature happy paths across Features 1–9.
- `tier2/` (`46` tests) — Boundary values, invalid inputs, security/RLS/origin checks, tampering, and rate limits.
- `tier3/` (`10` tests) — Cross-feature pairwise integration tests.
- `tier4/` (`6` tests) — End-to-end real-world judging & accessibility scenarios.

## Usage

### Offline Static Validation (`--dry-run` / `--list`)
```bash
node tests/e2e-moku/run.mjs --dry-run
```
Validates unique test IDs (`108` total), tier thresholds (`>=45` T1, `>=45` T2, `>=9` T3, `>=5` T4), and prints the test catalog with zero network, DB, or browser calls.

### Live Execution (`--live`)
```bash
node tests/e2e-moku/run.mjs --live --base-url http://localhost:3000 --allow-db-time-helper
```

### CLI Flags
- `--dry-run`, `--list`: Validate registry and print catalog (default if `--live` omitted).
- `--live`: Execute tests against `--base-url`.
- `--base-url <url>`: Target origin (defaults to `APP_ORIGIN` or `http://localhost:3000`).
- `--tier <1|2|3|4|all>`: Filter execution by tier (default `all`).
- `--feature <1..9>`: Filter execution by feature number.
- `--dm-mode <auto|enabled|disabled>`: Override `DM_ENABLED` probing (default `auto`).
- `--allow-db-time-helper`: Enable `SUPABASE_SECRET_KEY` time-travel & `JUDGE_C` state reset/restore; without it, time-travel tests report `SKIPPED_REQUIRES_TIME_HELPER`.
- `--include-rate-limit-stress`: Opt-in flag to run `429` burst tests (`T2-F8-05`, `T2-F8-06`).
- `--headed`: Run Chromium with a visible window.

## Environment Prerequisites

- Runtime secrets are loaded automatically if present from `.env.judges.local` (`JUDGE_A_*`, `JUDGE_B_*`, `JUDGE_C_*`) and `.env.local` (`APP_ORIGIN`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SIGNUPS_ENABLED`, `DM_ENABLED`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`).
- Optional `JUDGE_A_DM_PHRASE` / `JUDGE_B_DM_PHRASE` allow unlocking pre-existing judge Encrypted Inbox identities in fresh browser contexts without resetting server `dm_identities`.
- Playwright is resolved from local `node_modules/playwright`, `PLAYWRIGHT_PATH`, or the cached `_npx` Playwright installation.

## Cleanup & Judge Protection

- Judge `storageState` is cached once per run in an ephemeral temp directory (removed on exit) to protect the `auth` (`8/10m`) rate limit.
- Every mutating test wraps setup and execution in `try/finally` and runs `CleanupRegistry.runAll()` in `finally` to delete created posts, uploaded photos, comments, hearts, notes, active study sessions, synthetic DB rows, and restore captured judge profile snapshots and today's `study_card`.
- `JUDGE_C` is the designated disposable onboarding/profile/avatar test account (`T1-F2-01`, `T1-F2-03`, `T1-F9-02`, `T3-01`, `T3-05`, `T4-04`). Because deleting `JUDGE_C`'s `profiles` row cascades to `study_sessions`, `posts`, `notes`, and `dm_identities`, onboarding tests snapshot and restore `JUDGE_C`'s `profiles` and `dm_identities` rows in LIFO order (`profiles` restored before `dm_identities`) and delete any uploaded test avatar from `moku-media` Storage before restoring the profile snapshot. Non-test state must not rely on `JUDGE_C` retaining `study_sessions`, `posts`, `notes`, or custom avatars.
- Pre-existing `JUDGE_A` and `JUDGE_B` `dm_identities` rows are never deleted or overwritten.
- Opt-in rate-limit stress tests (`T2-F8-05`, `T2-F8-06`, tagged `stress: true`) execute after non-stress tests in `--live` runs so `JUDGE_C`'s `8/1m` `image` rate limit is never exhausted mid-run.
