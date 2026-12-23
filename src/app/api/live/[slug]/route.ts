import { AppError } from "@/lib/errors";
import { route } from "@/lib/http";
import { loadPublicLive } from "@/lib/race/public";

/** Vercel's CDN answers for five seconds, so a thousand families watching cost the database one query and not a thousand. */
const CACHE = "public, max-age=0, s-maxage=5, stale-while-revalidate=10";

export const GET = route<{ params: Promise<{ slug: string }> }>("live", async (_request, { params }) => {
  const data = await loadPublicLive((await params).slug);
  if (!data) throw new AppError(404, "NOT_FOUND", "This race is not public.");
  return Response.json({ ok: true, data }, { headers: { "Cache-Control": CACHE } });
});
