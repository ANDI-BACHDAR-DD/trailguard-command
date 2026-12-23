import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  // A GPX file of a long course goes through a server action. Vercel itself stops at 4.5 MB.
  experimental: { serverActions: { bodySizeLimit: "4.4mb" } },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
      ],
    },
    // The beacon page needs the newest worker at once; everything else it loads is cached by the worker itself.
    { source: "/beacon-sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    // The key is in the address after the #, which browsers never send. This keeps the rest of the address private too.
    { source: "/beacon/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "X-Robots-Tag", value: "noindex" }] },
  ],
};

export default config;
