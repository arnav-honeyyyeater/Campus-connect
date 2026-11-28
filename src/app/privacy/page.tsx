import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <main className="moku-page" style={{ maxWidth: "40rem", margin: "0 auto", padding: "4rem 1.5rem" }}>
      <Link href="/" className="moku-button">Back to Moku</Link>
      <h1 style={{ fontSize: "2rem", fontWeight: 600, margin: "1.5rem 0 1rem" }}>Privacy</h1>
      <div style={{ display: "grid", gap: "1rem", lineHeight: 1.65 }}>
        <p>Your profile, posts, Notes, and running focus countdown are visible to signed-in Moku members. Your email address is used for account access.</p>
        <p>Moku uses a session cookie to keep you signed in. When the Inbox is available, messages are encrypted on your device and Moku stores ciphertext and delivery information.</p>
        <p>
          Moku uses Cloudflare Turnstile to detect automated sign-in activity. Cloudflare processes signals such as your IP address and browser information for verification.
          {" "}
          <a className="underline" href="https://www.cloudflare.com/en-gb/turnstile-privacy-policy/">Read the Cloudflare Turnstile Privacy Addendum</a>.
        </p>
      </div>
    </main>
  );
}
