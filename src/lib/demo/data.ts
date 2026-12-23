export const DEMO_EMAIL = "demo@trailguard.dev";
export const DEMO_OWNER = "Rinjani SkyUltra Race Control";
export const DEMO_EVENT_ID = "5e1f0a7c-6d2b-4c3e-9a41-100000000100";
export const DEMO_SLUG = "rinjani-skyultra-100k";

export const EVENT = { title: "Rinjani SkyUltra 100K", location: "Mount Rinjani, Lombok", timeZone: "Asia/Makassar" };
export const ROUTE = { name: "Sembalun, summit ridge, Segara Anak, Senaru and back", attribution: "Trail data © OpenStreetMap contributors. Elevation: SRTM." };

/**
 * Distances are read off the compiled course. It is out and back, so Segara Anak and Torean are each passed twice.
 * Cut-offs are hours after the start: generous to the crater rim, then close to a 38 hour finish.
 */
export const STATIONS = [
  { name: "Plawangan Sembalun", distance: 14_408, cutoffHours: 6, dwellMinutes: 8, gear: "Jacket, gloves and headlamp checked before the summit ridge" },
  { name: "Segara Anak, outbound", distance: 26_057, cutoffHours: 11, dwellMinutes: 10, gear: "1.5 litres of water to the next station" },
  { name: "Torean, outbound", distance: 40_000, cutoffHours: 15.5, dwellMinutes: 6, gear: null },
  { name: "Senaru", distance: 54_077, cutoffHours: 20, dwellMinutes: 20, gear: "Drop bags. Spare headlamp battery checked" },
  { name: "Torean, return", distance: 68_154, cutoffHours: 24.5, dwellMinutes: 8, gear: null },
  { name: "Segara Anak, return", distance: 82_098, cutoffHours: 31.5, dwellMinutes: 12, gear: "Jacket worn for the climb to the rim" },
] as const;
export const FINISH = { name: "Sembalun Lawang", cutoffHours: 38 };

export type DemoRunner = {
  bib: string; name: string; gender: "M" | "F"; nationality: string; blood: string; allergies: string | null; contact: string;
  /** Flat-ground speed in km/h, or where to be on the course right now. The `at` runners are the ones to watch. */
  flatKmh: number; at?: "valley" | "crater descent" | "summit ridge" | "lake descent"; retiresAt?: number;
  /** Out of contact for this long, right now. */
  silentMinutes?: number;
  /** Sitting on the trail for this long, away from any station. The alert someone should answer first. */
  stoppedMinutes?: number;
  /** A dead zone they have come out of, in minutes before now. */
  lost?: { from: number; to: number };
};
/** The runner who starts in a dead zone, and whose beacon the demo hands to visitors. */
export const LOST_BIB = "100K-007";

const runner = (n: number, name: string, gender: "M" | "F", nationality: string, blood: string, allergies: string | null, contact: string, flatKmh: number, extra: Pick<DemoRunner, "at" | "retiresAt" | "silentMinutes" | "stoppedMinutes" | "lost"> = {}): DemoRunner =>
  ({ bib: `100K-${String(n).padStart(3, "0")}`, name, gender, nationality, blood, allergies, contact, flatKmh, ...extra });

/** Everyone here is invented, medical details included. */
export const RUNNERS: readonly DemoRunner[] = [
  runner(1, "Bayu Wirasena", "M", "IDN", "O+", null, "Sri Wirasena", 11.2),
  runner(2, "Marit Solheim", "F", "NOR", "A+", null, "Jon Solheim", 10.4),
  runner(3, "Kenta Morishige", "M", "JPN", "A+", "Shellfish", "Aya Morishige", 10.7),
  runner(4, "Lalu Hendra Saputra", "M", "IDN", "B+", null, "Baiq Rahmawati", 9.9, { lost: { from: 64, to: 31 } }),
  runner(5, "Teo Wen Jie", "M", "SGP", "O+", "Ibuprofen", "Teo Mei Lin", 9.2),
  runner(6, "Callum Rosewarne", "M", "AUS", "A-", null, "Tess Rosewarne", 8.8),
  runner(7, "Dewi Anjarsari", "F", "IDN", "B+", "Penicillin", "Agus Anjarsari", 8.4, { at: "valley", silentMinutes: 28 }),
  runner(8, "Priya Venkatesan", "F", "IND", "AB+", "Codeine", "Arun Venkatesan", 7.9, { at: "lake descent", stoppedMinutes: 19 }),
  runner(9, "Lucas Ferreirinha", "M", "PRT", "O+", null, "Ines Ferreirinha", 8.1, { lost: { from: 52, to: 40 } }),
  runner(10, "Nur Aisyah Zulkarnain", "F", "MYS", "O+", null, "Hafiz Zulkarnain", 7.6),
  runner(11, "Made Suardika", "M", "IDN", "A+", "Peanuts", "Ni Luh Suardika", 7.7),
  runner(12, "Hannah Whitcombe", "F", "GBR", "O-", null, "Mark Whitcombe", 7.2),
  runner(13, "Park Seo-yeong", "F", "KOR", "B+", null, "Park Ji-ho", 7.3),
  runner(14, "Reza Fahlevi Nasution", "M", "IDN", "O+", "Sulfa drugs", "Lina Nasution", 6.5, { at: "crater descent" }),
  runner(15, "Mateusz Zielonka", "M", "POL", "A+", null, "Ewa Zielonka", 6.9),
  runner(16, "Yoga Pramudya", "M", "IDN", "B-", null, "Ratih Pramudya", 6.7),
  runner(17, "Claire Beaumanoir", "F", "FRA", "A+", "Bee stings", "Luc Beaumanoir", 6.6),
  runner(18, "Ignatius Lumentut", "M", "IDN", "O+", null, "Grace Lumentut", 6.2),
  runner(19, "Somchai Rattanakul", "M", "THA", "B+", null, "Malee Rattanakul", 6.0),
  runner(20, "Wulan Kartikasari", "F", "IDN", "AB+", null, "Dimas Kartika", 5.8),
  runner(21, "Tobias Lindqvist", "M", "SWE", "A-", "Aspirin", "Karin Lindqvist", 4.4, { at: "summit ridge" }),
  runner(22, "Fitri Handayani", "F", "IDN", "O+", null, "Budi Handayani", 5.4),
  runner(23, "Garrett Okonjo", "M", "USA", "O+", null, "Dana Okonjo", 5.5),
  runner(24, "Siti Maesaroh", "F", "IDN", "A+", "Latex", "Yusuf Maesaroh", 5.0),
  runner(25, "Andreas Kellermann", "M", "DEU", "B+", null, "Ute Kellermann", 5.6, { retiresAt: 1 }),
];
/** Numbers Ofcom keeps out of use so that films and demos can print them. */
export const contactPhone = (index: number) => `+44 7700 900${String(100 + index).padStart(3, "0")}`;
