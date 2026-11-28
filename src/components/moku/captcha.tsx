"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render(
    node: HTMLElement,
    options: {
      sitekey: string;
      size: "normal" | "compact";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ): string;
  remove(id: string): void;
}

function turnstile() {
  return (window as Window & { turnstile?: TurnstileApi }).turnstile;
}

export const captchaSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

export function Captcha({
  onToken,
  attempt,
}: {
  onToken: (result: string) => void;
  attempt: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    const client = turnstile();
    if (!captchaSiteKey || !client || !container.current || !loaded) return;
    const id = client.render(container.current, {
      sitekey: captchaSiteKey,
      size: container.current.clientWidth < 300 ? "compact" : "normal",
      callback: (token) => {
        setError(false);
        onToken(token);
      },
      "expired-callback": () => onToken(""),
      "error-callback": () => {
        onToken("");
        setError(true);
      },
    });
    return () => client.remove(id);
  }, [loaded, onToken, attempt]);

  if (!captchaSiteKey) return null;
  return (
    <div className="moku-captcha">
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        strategy="afterInteractive"
        onReady={() => setLoaded(true)}
        onError={() => setError(true)}
      />
      <div ref={container} />
      {error && (
        <p className="moku-error" role="alert">
          Verification couldn’t load. Reload this page to try again.
        </p>
      )}
    </div>
  );
}
