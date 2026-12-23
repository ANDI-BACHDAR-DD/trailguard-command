import type { Profile } from "@/lib/geo/course";
import { formatMetres } from "@/lib/utils";

/** Layer tints of a relief map, one per 500 m, from valley green to bare summit rock. */
const TINTS = ["#d5e6cb", "#dfe9c7", "#ebeac4", "#efe2b8", "#ead3a8", "#dfc09a", "#d3b096", "#e3dbd6"];

/** The height at the top edge of the drawing: a round number a little above the highest point. */
export const ceiling = (profile: Profile) => Math.max(500, Math.ceil((profile.reduce((m, p) => Math.max(m, p.ele_m), 0) * 1.04 + 40) / 500) * 500);

/**
 * The course seen from the side, printed like a relief map: height as layer tints, a contour every 100 m and a heavier
 * one every 500 m, the course itself in purple. Stretches that were reconstructed carry an amber dashed line. The
 * drawing stretches to its box. Everything with letters or a fixed shape is HTML placed on top by percentage, so it
 * stays readable on a phone.
 */
export function Relief({ profile, gaps = [] }: { profile: Profile; gaps?: readonly { from: number; to: number }[] }) {
  const total = profile.at(-1)!.dist_m;
  const top = ceiling(profile);
  const point = (p: Profile[number]) => `${((p.dist_m / total) * 1000).toFixed(1)},${(top - Math.max(0, p.ele_m)).toFixed(0)}`;
  const line = profile.map(point);
  // Heights are labelled above the lowest valley, where the sky is empty on any course.
  const low = profile.reduce((best, p) => (p.ele_m < best.ele_m ? p : best));
  const labelAt = Math.min(88, Math.max(12, (low.dist_m / total) * 100));
  const step = top > 2000 ? 1000 : top > 1000 ? 500 : 250;
  const heights = Array.from({ length: Math.ceil(top / step) - 1 }, (_, i) => (i + 1) * step);
  return (
    <>
      {heights.map((m) => (
        <div key={m} className="absolute inset-x-0 border-t border-contour/25" style={{ bottom: `${(m / top) * 100}%` }} aria-hidden>
          <span className="absolute bottom-0.5 -translate-x-1/2 text-xs font-medium text-contour" style={{ left: `${labelAt}%` }}>{formatMetres(m)}</span>
        </div>
      ))}
      <svg viewBox={`0 0 1000 ${top}`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
        <clipPath id="land"><polygon points={`0,${top} ${line.join(" ")} 1000,${top}`} /></clipPath>
        <g clipPath="url(#land)">
          {Array.from({ length: top / 500 }, (_, i) => <rect key={i} x="0" width="1000" y={top - (i + 1) * 500} height="501" fill={TINTS[Math.min(i, TINTS.length - 1)]} />)}
          {Array.from({ length: top / 100 - 1 }, (_, i) => (i + 1) * 100).map((m) => (
            <line key={m} x1="0" x2="1000" y1={top - m} y2={top - m} stroke="#9a6a3c" strokeOpacity={m % 500 ? 0.28 : 0.75} strokeWidth={m % 500 ? 0.75 : 1.25} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        <polyline points={line.join(" ")} fill="none" stroke="#8e1f7b" strokeWidth="3" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {gaps.map((g) => {
          const part = profile.filter((p) => p.dist_m >= g.from - 100 && p.dist_m <= g.to + 100).map(point).join(" ");
          return (
            <g key={`${g.from}-${g.to}`} fill="none" strokeLinejoin="round">
              <polyline points={part} stroke="#fff" strokeWidth="6" vectorEffect="non-scaling-stroke" />
              <polyline points={part} stroke="#d97a00" strokeWidth="4" strokeDasharray="9 5" vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
      </svg>
    </>
  );
}
