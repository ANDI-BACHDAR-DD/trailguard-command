import Link from "next/link";

/** A mountain in contour lines with a control circle on its summit, as an orienteering map would print it. */
export const Logo = ({ href = "/" }: { href?: string }) => (
  <Link href={href} className="inline-flex items-center gap-2 text-xl font-extrabold tracking-tight">
    <svg viewBox="0 0 32 32" className="size-9" aria-hidden>
      <path d="M2 27 13 7l5 8 3-4 9 16z" fill="#cfe0c6" />
      <path d="M5.500 27 13 13.500l7 13.500M9 27l4-7 4 7" fill="none" stroke="#9a6a3c" strokeWidth="1.300" />
      <circle cx="13" cy="8" r="5.500" fill="none" stroke="#8e1f7b" strokeWidth="3" />
    </svg>
    <span className="translate-y-px">TrailGuard</span>
  </Link>
);
