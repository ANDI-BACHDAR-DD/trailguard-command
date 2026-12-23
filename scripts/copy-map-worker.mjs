// MapLibre draws in a web worker that it loads by address, so the worker cannot be bundled with the page. This puts the
// installed version's worker, and the module it imports, where the browser can fetch them. Runs before dev and build.
import { cpSync, mkdirSync } from "node:fs";

const [from, to] = ["node_modules/maplibre-gl/dist", "public/maplibre"];
mkdirSync(to, { recursive: true });
for (const file of ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"]) cpSync(`${from}/${file}`, `${to}/${file}`);
