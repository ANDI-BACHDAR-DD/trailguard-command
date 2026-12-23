import type { Profile } from "@/lib/geo/course";
import { formatMetres } from "@/lib/utils";

/** Layer tints of a relief map, one per 500 m, from valley green to bare summit rock. */
const TINTS = ["#d5e6cb", "#dfe9c7", "#ebeac4", "#efe2b8", "#ead3a8", "#dfc09a", "#d3b096", "#e3dbd6"];
export const TOP_M = 4000;

/**
 * The course seen from the side, printed like a relief map: height as layer tints, a contour every 100 m and a heavier
 * one every 500 m, the course itself in purple. The drawing stretches to its box. Everything with letters or a fixed
 * shape is HTML placed on top by percentage, so it stays readable on a phone.
 */
export function Relief({ profile }: { profile: Profile }) {
  const total = profile.at(-1)!.dist_m;
  // One point per 0.1 % of the width is finer than a screen can show.
  const line = profile.map((p) => `${((p.dist_m / total) * 1000).toFixed(1)},${(TOP_M - p.ele_m).toFixed(0)}`);
  // Heights are labelled above the lowest valley, where the sky is empty on any course.
  const low = profile.reduce((best, p) => (p.ele_m < best.ele_m ? p : best));
  const labelAt = Math.min(88, Math.max(12, (low.dist_m / total) * 100));
  const thousands = [1000, 2000, 3000];
  return (
    <>
      {thousands.map((m) => (
        <div key={m} className="absolute inset-x-0 border-t border-contour/25" style={{ bottom: `${(m / TOP_M) * 100}%` }} aria-hidden>
          <span className="absolute bottom-0.5 -translate-x-1/2 text-xs font-medium text-contour" style={{ left: `${labelAt}%` }}>{formatMetres(m)}</span>
        </div>
      ))}
      <svg viewBox={`0 0 1000 ${TOP_M}`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
        <clipPath id="land"><polygon points={`0,${TOP_M} ${line.join(" ")} 1000,${TOP_M}`} /></clipPath>
        <g clipPath="url(#land)">
          {TINTS.map((fill, i) => <rect key={fill} x="0" width="1000" y={TOP_M - (i + 1) * 500} height="501" fill={fill} />)}
          {Array.from({ length: TOP_M / 100 - 1 }, (_, i) => (i + 1) * 100).map((m) => (
            <line key={m} x1="0" x2="1000" y1={TOP_M - m} y2={TOP_M - m} stroke="#9a6a3c" strokeOpacity={m % 500 ? 0.28 : 0.75} strokeWidth={m % 500 ? 0.75 : 1.25} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        <polyline points={line.join(" ")} fill="none" stroke="#8e1f7b" strokeWidth="3" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </>
  );
}
