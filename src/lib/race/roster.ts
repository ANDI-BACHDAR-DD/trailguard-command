import { z } from "zod";

const optional = (max: number) => z.string().trim().max(max, `Use at most ${max} characters.`).transform((v) => v || null).nullish().transform((v) => v ?? null);
const blood = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

const line = z.object({
  bib: z.string().trim().toUpperCase().regex(/^[A-Z0-9]+(-[A-Z0-9]+)*$/, "The bib may have letters, digits and dashes.").max(20, "The bib is too long."),
  name: z.string().trim().min(1, "The name is missing.").max(80, "The name is too long."),
  gender: z.string().trim().toUpperCase().pipe(z.enum(["M", "F"], "Write M or F as the third value.")),
  nationality: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Write the country as three letters, like IDN."),
  blood: z.string().trim().toUpperCase().transform((v) => v || null).pipe(z.enum(blood, "The blood type should look like O+ or AB-.").nullable()).nullish().transform((v) => v ?? null),
  allergies: optional(200), contact: optional(80), phone: optional(30),
});
export type RosterEntry = z.output<typeof line>;
const COLUMNS = ["bib", "name", "gender", "nationality", "blood", "allergies", "contact", "phone"] as const;
export const MAX_RUNNERS = 500;

/** Splits one line at commas, semicolons or tabs, whichever a spreadsheet produced, and honours double quotes. */
function cells(text: string): string[] {
  const separator = text.includes("\t") ? "\t" : text.includes(";") ? ";" : ",";
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      if (quoted && text[i + 1] === '"') cell += text[++i]!;
      else quoted = !quoted;
    } else if (c === separator && !quoted) {
      out.push(cell);
      cell = "";
    } else cell += c;
  }
  return [...out, cell];
}

/** Reads a pasted runner list, one runner per line. Every problem is reported with its line, and then nothing is added. */
export function readRoster(text: string): { entries: RosterEntry[]; problems: string[] } {
  const entries: RosterEntry[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim() || (index === 0 && /^"?bib/i.test(raw.trim()))) return;
    const values = cells(raw);
    const result = line.safeParse(Object.fromEntries(COLUMNS.map((c, i) => [c, values[i] ?? (i < 4 ? "" : undefined)])));
    if (!result.success) problems.push(`Line ${index + 1}: ${result.error.issues[0]!.message}`);
    else if (seen.has(result.data.bib)) problems.push(`Line ${index + 1}: bib ${result.data.bib} is in the list twice.`);
    else {
      seen.add(result.data.bib);
      entries.push(result.data);
    }
  });
  if (entries.length > MAX_RUNNERS) problems.push(`A race can have at most ${MAX_RUNNERS} runners.`);
  if (!entries.length && !problems.length) problems.push("Paste at least one runner.");
  return { entries, problems };
}
