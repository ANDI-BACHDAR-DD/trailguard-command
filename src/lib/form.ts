import type { z } from "zod";
import { AppError } from "./errors";

export type FormState = { error?: string; success?: string; fields?: Record<string, string> };

/** First message per field, keyed by the input's name. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[issue.path.join(".") || "form"] ??= issue.message;
  return fields;
}

/** The form's answer to an error raised for one of its fields, or null when it was something else. */
export const errorFields = (error: unknown): FormState | null => (error instanceof AppError && error.extra.fields ? { fields: error.extra.fields } : null);
