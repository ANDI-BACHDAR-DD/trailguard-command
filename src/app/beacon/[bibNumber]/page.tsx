import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { BeaconLoader } from "@/components/beacon/loader";

export const metadata: Metadata = { title: "Runner beacon", robots: { index: false }, referrer: "no-referrer" };
export const viewport: Viewport = { themeColor: "#ffffff" };

/** Holds nothing about the runner: the key after the # never reaches the server with the address, so the page asks for the rest itself. */
export default async function BeaconPage({ params }: PageProps<"/beacon/[bibNumber]">) {
  const bib = decodeURIComponent((await params).bibNumber).toUpperCase();
  if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(bib) || bib.length > 20) notFound();
  return <BeaconLoader bib={bib} />;
}
