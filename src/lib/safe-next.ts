export const APP_HOME = "/dashboard";

/** Only allows paths inside the app, so ?next= cannot send someone to another site after login. */
export function safeNext(value: unknown): string {
  return typeof value === "string" && /^\/dashboard(\/races\/(new|[0-9a-f-]{36})|\/command\/[0-9a-f-]{36})?$/.test(value) ? value : APP_HOME;
}
