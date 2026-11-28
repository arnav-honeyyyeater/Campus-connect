import Link from "next/link";

export default function NotFound() {
  return (
    <main style={{ maxWidth: "36rem", margin: "10vh auto", padding: "1.5rem" }}>
      <h1 style={{ fontSize: "2rem", fontWeight: 600 }}>Page unavailable</h1>
      <p>Head back to Moku to find your feed and focus timer.</p>
      <Link
        href="/"
        style={{
          textDecoration: "underline",
          marginTop: "1.5rem",
          display: "inline-block",
        }}
      >
        Return to Moku
      </Link>
    </main>
  );
}
