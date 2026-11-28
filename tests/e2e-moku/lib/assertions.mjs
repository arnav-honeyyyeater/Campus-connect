export class SkipTestError extends Error {
  constructor(reason, details = "") {
    super(details ? `${reason}: ${details}` : reason);
    this.name = "SkipTestError";
    this.reason = reason;
    this.details = details;
  }
}

export function skipTest(reason, details = "") {
  throw new SkipTestError(reason, details);
}

export function assert(condition, message) {
  if (!condition) {
    throw new Error(message || "Assertion failed");
  }
}

export function assertEqual(actual, expected, label = "value") {
  if (actual !== expected) {
    throw new Error(`Expected ${label} to be ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertMatch(value, pattern, label = "value") {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`Expected ${label} (${JSON.stringify(value)}) to match ${pattern}`);
  }
}

export function assertIncludes(haystack, needle, label = "text") {
  if (typeof haystack !== "string" || !haystack.includes(needle)) {
    throw new Error(`Expected ${label} to include ${JSON.stringify(needle)}, got ${JSON.stringify(haystack)}`);
  }
}

export async function assertNoHorizontalOverflow(page, label = "viewport") {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert(
    metrics.scrollWidth <= metrics.innerWidth,
    `Horizontal overflow at ${label}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  );
}

export async function assertDesktopComposerWithinViewport(page, label = "desktop composer") {
  await assertNoHorizontalOverflow(page, label);
  const metrics = await page.evaluate(() => {
    const input = document.getElementById("encrypted-message");
    const form = input?.closest("form");
    const button = form?.querySelector("button[type='submit']");
    if (!input || !button) {
      return { missing: true, innerHeight: window.innerHeight, innerWidth: window.innerWidth };
    }
    const iRect = input.getBoundingClientRect();
    const bRect = button.getBoundingClientRect();
    return {
      missing: false,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      input: { x: iRect.x, y: iRect.y, width: iRect.width, height: iRect.height },
      button: { x: bRect.x, y: bRect.y, width: bRect.width, height: bRect.height },
    };
  });

  assert(!metrics.missing, `${label}: #encrypted-message or submit button not found`);
  for (const [name, box] of [["input", metrics.input], ["button", metrics.button]]) {
    assert(box.width > 0 && box.height > 0, `${label} ${name} has zero size`);
    assert(
      box.y >= 0 && box.y + box.height <= metrics.innerHeight,
      `${label} ${name} overflows vertical viewport: y=${box.y}, bottom=${box.y + box.height}, innerHeight=${metrics.innerHeight}`,
    );
    assert(
      box.x >= 0 && box.x + box.width <= metrics.innerWidth,
      `${label} ${name} overflows horizontal viewport: x=${box.x}, right=${box.x + box.width}, innerWidth=${metrics.innerWidth}`,
    );
  }
}

export async function assertReducedMotion(page, selector = "a, button") {
  const durations = await page.evaluate((sel) => {
    const elements = Array.from(document.querySelectorAll(sel)).slice(0, 12);
    return elements.map((el) => {
      const style = getComputedStyle(el);
      const parseSeconds = (raw) => Math.max(
        ...raw.split(",").map((part) => {
          const trimmed = part.trim();
          if (trimmed.endsWith("ms")) return Number.parseFloat(trimmed) / 1000 || 0;
          if (trimmed.endsWith("s")) return Number.parseFloat(trimmed) || 0;
          return 0;
        }),
      );
      return {
        transition: parseSeconds(style.transitionDuration || "0s"),
        animation: parseSeconds(style.animationDuration || "0s"),
      };
    });
  }, selector);

  assert(durations.length > 0, `No elements matched ${selector} for reduced motion check`);
  for (const entry of durations) {
    assert(entry.transition <= 0.011, `Transition duration too long under reducedMotion: ${entry.transition}s`);
    assert(entry.animation <= 0.011, `Animation duration too long under reducedMotion: ${entry.animation}s`);
  }
}

export function assertCookieFlags(cookies) {
  const authCookies = cookies.filter((cookie) => cookie.name.includes("auth-token"));
  assert(authCookies.length > 0, "Expected at least one sb-*-auth-token cookie");
  for (const cookie of authCookies) {
    assert(cookie.httpOnly === true, `Expected cookie ${cookie.name} to be HttpOnly`);
    assert(
      cookie.sameSite === "Lax" || cookie.sameSite === "Strict",
      `Expected cookie ${cookie.name} SameSite=Lax/Strict, got ${cookie.sameSite}`,
    );
  }
}

export function createMonitorState() {
  return {
    pageErrors: [],
    unexpected5xx: [],
    dmPayloads: [],
    wsFrames: [],
    allow5xxPaths: new Set(),
  };
}

export function attachPageMonitors(page, baseUrl, monitor = createMonitorState()) {
  const origin = new URL(baseUrl).origin;

  page.on("pageerror", (error) => {
    monitor.pageErrors.push({
      url: page.url(),
      message: error instanceof Error ? error.message : String(error),
    });
  });

  page.on("response", async (response) => {
    const url = response.url();
    if (!url.startsWith(origin)) return;
    const status = response.status();
    const pathname = new URL(url).pathname;

    if (status >= 500 && !monitor.allow5xxPaths.has(pathname)) {
      monitor.unexpected5xx.push({ url, status });
    }

    if (pathname === "/api/dm") {
      const req = response.request();
      const postData = req.postData() || "";
      let respText = "";
      try {
        respText = await response.text();
      } catch {
        respText = "";
      }
      monitor.dmPayloads.push({
        method: req.method(),
        url,
        requestBody: postData,
        responseBody: respText,
      });
    }
  });

  page.on("websocket", (ws) => {
    ws.on("framesent", (event) => {
      if (typeof event.payload === "string") {
        monitor.wsFrames.push({ direction: "sent", payload: event.payload });
      }
    });
    ws.on("framereceived", (event) => {
      if (typeof event.payload === "string") {
        monitor.wsFrames.push({ direction: "received", payload: event.payload });
      }
    });
  });

  return monitor;
}

export function assertNoPlaintextLeak(monitor, forbiddenStrings) {
  const needles = forbiddenStrings.filter((s) => typeof s === "string" && s.length >= 4);
  if (!needles.length) return;

  for (const entry of monitor.dmPayloads) {
    for (const needle of needles) {
      assert(!entry.requestBody.includes(needle), `Plaintext leak in /api/dm request (${entry.method})`);
      assert(!entry.responseBody.includes(needle), `Plaintext leak in /api/dm response (${entry.method})`);
    }
  }
  for (const frame of monitor.wsFrames) {
    for (const needle of needles) {
      assert(!frame.payload.includes(needle), `Plaintext leak in WebSocket ${frame.direction} frame`);
    }
  }
}

export function assertMonitorClean(monitor) {
  assert(
    monitor.pageErrors.length === 0,
    `Uncaught pageerror(s): ${monitor.pageErrors.map((e) => `${e.url}: ${e.message}`).join(" | ")}`,
  );
  assert(
    monitor.unexpected5xx.length === 0,
    `Unexpected 5xx response(s): ${monitor.unexpected5xx.map((e) => `${e.status} ${e.url}`).join(" | ")}`,
  );
}
