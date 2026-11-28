import Link from "next/link";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link className="moku-brand" href={href} aria-label="Moku home">
      <span className="moku-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>
        moku<span className="moku-brand-period">.</span>
      </span>
    </Link>
  );
}
