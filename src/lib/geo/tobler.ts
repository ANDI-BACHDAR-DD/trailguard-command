/**
 * Tobler's hiking function: walking speed on a slope, in km/h. Fastest, 6 km/h, on a gentle descent of 5 %.
 * `grade` is rise over run, so 0.25 is a climb of 25 %.
 */
export const toblerKmh = (grade: number) => 6 * Math.exp(-3.5 * Math.abs(grade + 0.05));

const FLAT = toblerKmh(0);

/** How much of their flat-ground speed someone keeps on a slope: 1 on the flat, 0.42 on a 25 % climb. */
export const slopeFactor = (grade: number) => toblerKmh(grade) / FLAT;

/** Grade-adjusted pace in min/km: the pace on flat ground that would take the same effort as this speed on this slope. */
export const gradeAdjustedPace = (speedKmh: number, grade: number) => (60 * slopeFactor(grade)) / speedKmh;
