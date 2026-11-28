import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const E2E_ROOT = path.resolve(currentDir, "..");
export const REPO_ROOT = path.resolve(E2E_ROOT, "..", "..");

const FALLBACK_PLAYWRIGHT_PATH =
  "C:/Users/honey/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright";

export function parseCliArgs(argv) {
  const options = {
    dryRun: false,
    live: false,
    baseUrl: null,
    tier: "all",
    feature: null,
    dmMode: "auto",
    allowDbTimeHelper: false,
    includeRateLimitStress: false,
    headed: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inlineValue] = arg.startsWith("--") && arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];

    const takeValue = () => {
      if (inlineValue !== undefined) {
        if (!inlineValue.trim()) {
          throw new Error(`Missing value for ${flag}`);
        }
        return inlineValue;
      }
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case "--dry-run":
      case "--list":
        options.dryRun = true;
        break;
      case "--live":
        options.live = true;
        break;
      case "--base-url":
        options.baseUrl = takeValue();
        break;
      case "--tier": {
        const value = takeValue().toLowerCase();
        if (!["1", "2", "3", "4", "all"].includes(value)) {
          throw new Error(`Invalid --tier value "${value}". Use 1, 2, 3, 4, or all.`);
        }
        options.tier = value;
        break;
      }
      case "--feature": {
        const value = Number(takeValue());
        if (!Number.isInteger(value) || value < 1 || value > 9) {
          throw new Error(`Invalid --feature value. Use an integer 1..9.`);
        }
        options.feature = value;
        break;
      }
      case "--dm-mode": {
        const value = takeValue().toLowerCase();
        if (!["auto", "enabled", "disabled"].includes(value)) {
          throw new Error(`Invalid --dm-mode value "${value}". Use auto, enabled, or disabled.`);
        }
        options.dmMode = value;
        break;
      }
      case "--allow-db-time-helper":
        options.allowDbTimeHelper = true;
        break;
      case "--include-rate-limit-stress":
        options.includeRateLimitStress = true;
        break;
      case "--headed":
        options.headed = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown CLI option: ${arg}`);
    }
  }

  if (!options.dryRun && !options.live && !options.help) {
    options.dryRun = true;
  }
  if (options.dryRun && options.live) {
    throw new Error("Cannot combine --dry-run/--list with --live.");
  }

  return options;
}

export function loadSuiteEnv(repoRoot = REPO_ROOT) {
  for (const fileName of [".env.judges.local", ".env.local"]) {
    const filePath = path.join(repoRoot, fileName);
    if (existsSync(filePath)) {
      process.loadEnvFile(filePath);
    }
  }
}

export function resolveBaseUrl(cliBaseUrl) {
  if (cliBaseUrl !== null && !cliBaseUrl.trim()) {
    throw new Error("Missing value for --base-url");
  }
  const raw = cliBaseUrl || process.env.APP_ORIGIN || "http://localhost:3000";
  return new URL(raw).origin;
}

export function resolvePlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = ["playwright"];
  if (process.env.PLAYWRIGHT_PATH) {
    candidates.push(process.env.PLAYWRIGHT_PATH);
  }
  candidates.push(FALLBACK_PLAYWRIGHT_PATH);

  const errors = [];
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod?.chromium) return mod;
    } catch (error) {
      errors.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Unable to resolve Playwright package.\nTried:\n- ${errors.join("\n- ")}`);
}

export function getJudgesConfig() {
  return {
    A: {
      key: "A",
      email: process.env.JUDGE_A_EMAIL?.trim() || "",
      password: process.env.JUDGE_A_PASSWORD || "",
      dmPhrase: process.env.JUDGE_A_DM_PHRASE?.trim() || "",
    },
    B: {
      key: "B",
      email: process.env.JUDGE_B_EMAIL?.trim() || "",
      password: process.env.JUDGE_B_PASSWORD || "",
      dmPhrase: process.env.JUDGE_B_DM_PHRASE?.trim() || "",
    },
    C: {
      key: "C",
      email: process.env.JUDGE_C_EMAIL?.trim() || "",
      password: process.env.JUDGE_C_PASSWORD || "",
      dmPhrase: process.env.JUDGE_C_DM_PHRASE?.trim() || "",
    },
  };
}

export function createTempStateDir(runId) {
  const antigravityScratch = path.join(os.homedir(), ".gemini", "antigravity", "scratch", "teamwork_tmp");
  const baseDir = existsSync(path.join(os.homedir(), ".gemini", "antigravity"))
    ? antigravityScratch
    : path.join(os.tmpdir(), "moku-e2e-tmp");
  const dir = path.join(baseDir, `e2e-moku-${runId}`);
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
