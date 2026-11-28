"use client";

export default function AppError({ reset }: { reset: () => void }) {
  return (
    <section className="moku-empty">
      <h1>This page couldn’t load</h1>
      <p role="alert">Check your connection and try again.</p>
      <button type="button" className="moku-button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
