import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

const site = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");
const description = "Race control for mountain ultras: GPS positions measured along the course with PostGIS, cut-off projections and rescue units in one place.";

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: { default: "TrailGuard: race control for mountain ultras", template: "%s | TrailGuard" },
  description,
  openGraph: { type: "website", locale: "en_US", siteName: "TrailGuard", description },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
