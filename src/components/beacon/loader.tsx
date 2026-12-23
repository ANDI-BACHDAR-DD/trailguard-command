"use client";

import dynamic from "next/dynamic";

const BeaconScreen = dynamic(() => import("./beacon-screen"), { ssr: false, loading: () => <p className="p-6 text-lg text-muted" role="status">Opening the beacon.</p> });

export const BeaconLoader = ({ bib }: { bib: string }) => <BeaconScreen key={bib} bib={bib} />;
