"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import mlcontour from "maplibre-contour";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import MapView, { Layer, Marker, NavigationControl, Popup, ScaleControl, Source, type MapRef } from "react-map-gl/maplibre";
import { Button } from "@/components/ui/button";
import type { Profile } from "@/lib/geo/course";
import type { Vertex } from "@/lib/geo/network";
import { cn, formatKm } from "@/lib/utils";
import { AMBER, cameraFor, collection, courseAt, kilometres, recorded, reliefStyle, RESCUE, ring, slice, STEEPNESS, steepnessLines, towardsSummit, way } from "./map-style";
import { MARKS, type MapRunner } from "./marks";
import { useGlide } from "./use-glide";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
const dem = new mlcontour.DemSource({ url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", encoding: "terrarium", maxzoom: 13, worker: true });
dem.setupMaplibre(maplibregl);
const STYLE = reliefStyle({ shared: dem.sharedDemProtocolUrl, contours: dem.contourProtocolUrl({ thresholds: { 10: [200, 1000], 12: [100, 500], 13: [50, 250], 15: [20, 100] }, contourLayer: "contours", elevationKey: "ele", levelKey: "level" }) });
/** From here on there is room to write everybody's name. */
const NAMES_FROM_ZOOM = 14;
const TILT = 52;

/** Where the page scrolls, one finger scrolls it and two move the map. */
const pageScrolls = () => window.matchMedia("(max-width: 1023px)").matches;
const canDraw = () => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } };

export type Focus = { lng: number; lat: number; stamp: number; zoom?: number };
export type MapStation = { id: string; kind: string; name: string; sequence: number; distance: number; radius: number; lng: number; lat: number };
export type MapUnit = { id: string; callsign: string; status: string; lng: number | null; lat: number | null };
/** The way a runner is expected to take, with the clock time at some places on it, and where they probably are when nobody hears from them. */
export type Ahead = { from: number; to: number; marks: { m: number; label: string }[]; probably: { from: number; likely: number; to: number } | null };
type Place = { key: string; lng: number; lat: number; label: string; stations: MapStation[] };

const NONE: never[] = [];
const round = { "line-join": "round", "line-cap": "round" } as const;
const wide = (far: number, near: number) => ["interpolate", ["linear"], ["zoom"], 9, far, 14, near] as unknown as number;

function RaceMap({ route, stations, runners, units = NONE, gaps = NONE, track = NONE, ways = NONE, ahead = null, selected, onSelect, scrub = null, focus, runnerCard, stationCard }: {
  route: { vertices: readonly Vertex[]; profile: Profile; total: number; attribution: string | null }; stations: readonly MapStation[]; runners: readonly MapRunner[]; units?: readonly MapUnit[];
  gaps?: readonly { from: number; to: number }[]; track?: Parameters<typeof recorded>[0]; ways?: readonly { path: [number, number][] }[]; ahead?: Ahead | null;
  selected: string | null; onSelect: (runnerId: string) => void; scrub?: number | null; focus: Focus | null; runnerCard: (runnerId: string) => ReactNode; stationCard: (station: MapStation) => ReactNode;
}) {
  const map = useRef<MapRef>(null);
  const [drawable] = useState(canDraw);
  const [shared] = useState(pageScrolls);
  // The map is not on the page yet, so its size is a guess from the window's. Close is enough to start with.
  const [first] = useState(() => {
    const bearing = towardsSummit(route.vertices);
    const { center: [longitude, latitude], zoom } = cameraFor(route.vertices, bearing, { width: window.innerWidth - (shared ? 0 : 304), height: window.innerHeight * 0.6 });
    return { longitude, latitude, zoom, bearing, pitch: TILT };
  });
  const [flat, setFlat] = useState(false);
  const [close, setClose] = useState(false);
  const [names, setNames] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [openPlace, setOpenPlace] = useState<string | null>(null);
  const { vertices, profile, total } = route;

  const bearing = useMemo(() => towardsSummit(vertices), [vertices]);
  const steep = useMemo(() => steepnessLines(vertices, profile), [vertices, profile]);
  const kms = useMemo(() => kilometres(vertices, total), [vertices, total]);
  const fences = useMemo(() => collection(stations.map((s) => ring(s, s.radius))), [stations]);
  const missing = useMemo(() => collection(gaps.map((g) => slice(vertices, g.from, g.to))), [gaps, vertices]);
  const steps = useMemo(() => recorded(track), [track]);
  const routes = useMemo(() => ways.map((w) => way(w.path)), [ways]);
  const [next, probably] = useMemo(() => [ahead ? slice(vertices, ahead.from, ahead.to) : collection([]), ahead?.probably ? slice(vertices, ahead.probably.from, ahead.probably.to) : collection([])], [ahead, vertices]);
  const at = scrub === null ? null : courseAt(vertices, scrub);
  const ghost = ahead?.probably ? courseAt(vertices, ahead.probably.likely) : null;

  // A camp that serves twice is one place on the map, so one marker carries both numbers. It stands beside the place,
  // which the geofence marks, or the runners resting there would cover it.
  const places = useMemo(() => {
    const found: Place[] = [];
    for (const s of stations) {
      const label = s.kind === "FINISH" ? "F" : String(s.sequence);
      const same = found.find((p) => Math.hypot(p.lng - s.lng, p.lat - s.lat) < 0.0015);
      if (same) { same.label += ` ${label}`; same.stations.push(s); } else found.push({ key: s.id, lng: s.lng, lat: s.lat, label, stations: [s] });
    }
    return found;
  }, [stations]);
  const shownPlace = places.find((p) => p.key === openPlace);

  const spots = useGlide(runners);
  const unitSpots = useGlide(units);
  const spotOf = (r: { id: string; lng: number | null; lat: number | null }, from: typeof spots) => from.get(r.id) ?? (r.lng === null || r.lat === null ? null : ([r.lng, r.lat] as const));
  const carded = runners.find((r) => r.id === hovered);
  const cardAt = carded && spotOf(carded, spots);

const showAll = (level: boolean, duration: number) => {
    const box = map.current?.getContainer();
    if (box) map.current?.easeTo({ ...cameraFor(vertices, level ? 0 : bearing, { width: box.clientWidth, height: box.clientHeight }), pitch: level ? 0 : TILT, bearing: level ? 0 : bearing, duration });
  };

  useEffect(() => { if (focus) map.current?.flyTo({ center: [focus.lng, focus.lat], zoom: Math.max(map.current.getZoom(), focus.zoom ?? 13.2), duration: 1800 }); }, [focus]);

  if (!drawable) return <p className="grid h-full place-items-center p-8 text-center text-muted">This browser cannot draw the 3D map because WebGL is off. Everything else on this page works without it.</p>;
  return (
    <div className="relative size-full">
      {/* Isolated, or the markers would lie on top of the buttons and the key. */}
      <div className="isolate size-full">
      <MapView ref={map} mapLib={maplibregl} mapStyle={STYLE} initialViewState={first} minZoom={8} maxZoom={16.5} maxPitch={78}
        attributionControl={{ compact: true }} cursor="grab" cooperativeGestures={shared} onZoom={(e) => setClose(e.viewState.zoom >= NAMES_FROM_ZOOM)} onClick={() => setOpenPlace(null)}>
        <Source id="fences" type="geojson" data={fences}>
          <Layer id="fence-fill" type="fill" paint={{ "fill-color": "#8e1f7b", "fill-opacity": 0.16 }} />
          <Layer id="fence-line" type="line" paint={{ "line-color": "#8e1f7b", "line-width": 1.5 }} />
        </Source>
        <Source id="route" type="geojson" data={steep} {...(route.attribution && { attribution: route.attribution })}>
          <Layer id="route-casing" type="line" layout={round} paint={{ "line-color": "#ffffff", "line-width": wide(4, 9) }} />
          <Layer id="route-line" type="line" layout={round} paint={{ "line-color": ["match", ["get", "steep"], 0, STEEPNESS[0].color, 1, STEEPNESS[1].color, 2, STEEPNESS[2].color, STEEPNESS[3].color], "line-width": wide(2.4, 5.5) }} />
        </Source>
        <Source id="probably" type="geojson" data={probably}>
          <Layer id="probably-band" type="line" layout={round} paint={{ "line-color": AMBER, "line-opacity": 0.4, "line-width": wide(12, 24) }} />
        </Source>
        <Source id="next" type="geojson" data={next}>
          <Layer id="next-casing" type="line" layout={round} paint={{ "line-color": "#ffffff", "line-width": wide(6, 11) }} />
          <Layer id="next-line" type="line" layout={{ "line-join": "round" }} paint={{ "line-color": "#16241f", "line-width": wide(3, 5.5), "line-dasharray": [0.6, 0.9] }} />
          <Layer id="next-arrows" type="symbol" layout={{ "symbol-placement": "line", "symbol-spacing": 90, "text-field": "▶", "text-font": ["Noto Sans Regular"], "text-size": 15, "text-keep-upright": false, "text-allow-overlap": true, "text-ignore-placement": true, "text-pitch-alignment": "map" }} paint={{ "text-color": "#16241f", "text-halo-color": "#ffffff", "text-halo-width": 2 }} />
        </Source>
        <Source id="steps" type="geojson" data={steps}>
          <Layer id="steps-line" type="line" layout={round} paint={{ "line-color": "#16241f", "line-width": wide(2, 3.5) }} />
        </Source>
        <Source id="gaps" type="geojson" data={missing}>
          <Layer id="gaps-casing" type="line" paint={{ "line-color": "#ffffff", "line-width": wide(5, 9) }} />
          <Layer id="gaps-line" type="line" paint={{ "line-color": AMBER, "line-width": wide(3, 5.5), "line-dasharray": [1.8, 1.2] }} />
        </Source>
        {/* The quickest unit's way on top, the runner-up's fainter below it. */}
        {[...routes].reverse().map((data, i, all) => {
          const first = i === all.length - 1;
          return (
            <Source key={first ? "first" : "second"} id={`way-${first ? 1 : 2}`} type="geojson" data={data}>
              <Layer id={`way-casing-${first ? 1 : 2}`} type="line" layout={{ "line-join": "round" }} paint={{ "line-color": "#ffffff", "line-width": first ? 8 : 5, "line-opacity": first ? 1 : 0.7 }} />
              <Layer id={`way-line-${first ? 1 : 2}`} type="line" layout={{ "line-join": "round" }} paint={{ "line-color": RESCUE, "line-width": first ? 4.5 : 2.5, "line-opacity": first ? 1 : 0.6 }} />
            </Source>
          );
        })}
        <Source id="kms" type="geojson" data={kms}>
          {([[10, 9.5], [5, 11.5], [1, 13.2]] as const).map(([every, from]) => (
            <Layer key={every} id={`km-${every}`} type="symbol" minzoom={from} filter={["==", ["get", "every"], every]} layout={{ "text-field": ["concat", "km ", ["get", "km"]], "text-font": ["Noto Sans Bold"], "text-size": every === 1 ? 10.5 : 12, "text-anchor": "top-left", "text-offset": [0.5, 0.2], "text-padding": 4 }} paint={{ "text-color": "#6d155e", "text-halo-color": "#ffffff", "text-halo-width": 1.6 }} />
          ))}
        </Source>

        {places.map((p) => (
          <Marker key={p.key} longitude={p.lng} latitude={p.lat} anchor="right" offset={[-9, 0]} opacityWhenCovered="0.35" style={{ zIndex: 1 }}>
            <button type="button" aria-expanded={openPlace === p.key} aria-label={p.stations.map((s) => `${s.name}, km ${formatKm(s.distance)}`).join(" and ")} onClick={(e) => { e.stopPropagation(); setOpenPlace(openPlace === p.key ? null : p.key); }}
              className="flex items-center gap-1 text-xs leading-none font-extrabold text-course">
              {(close || names) && <span className="rounded-sm bg-white/92 px-1.5 py-1">{p.stations[0]!.name.replace(/, (outbound|return)$/, "")}</span>}
              <span className="num grid h-6 min-w-6 place-items-center rounded-full border-[2.5px] border-course bg-white px-1 hover:bg-course-soft">{p.label}</span>
            </button>
          </Marker>
        ))}
        {ahead?.marks.map((m) => { const { lng, lat } = courseAt(vertices, m.m); return (
          <Marker key={m.label} longitude={lng} latitude={lat} anchor="left" offset={[-5, 0]} opacityWhenCovered="0.35" style={{ zIndex: 2, pointerEvents: "none" }}>
            <span className="num flex items-center gap-1 text-xs font-bold"><span aria-hidden className="size-2.5 rounded-full border-2 border-ink bg-white" /><span className="rounded-sm border border-ink/40 bg-white px-1 py-0.5 leading-none"><span className="sr-only">Expected here at </span>{m.label}</span></span>
          </Marker>
        ); })}
        {ghost && (
          <Marker longitude={ghost.lng} latitude={ghost.lat} style={{ zIndex: 5, pointerEvents: "none" }}>
            <span className="relative grid place-items-center"><span aria-hidden className="block size-5 rounded-full border-[3px] border-dashed border-[#a84e00] bg-white/85" /><span className="absolute top-full mt-0.5 rounded-sm bg-[#a84e00] px-1.5 py-0.5 text-xs font-bold whitespace-nowrap text-white">Probably here now</span></span>
          </Marker>
        )}
        {units.map((u) => { const spot = spotOf(u, unitSpots); return spot && (
          <Marker key={u.id} longitude={spot[0]} latitude={spot[1]} anchor="bottom" offset={[0, -10]} opacityWhenCovered="0.35" style={{ zIndex: 3 }}>
            <span title={`${u.callsign}, ${u.status === "AVAILABLE" ? "available" : "on its way"}`} className={cn("flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-bold text-white", u.status === "AVAILABLE" ? "bg-[#1b5fa8]" : "bg-[#0d3866] ring-2 ring-white")}>
              <span aria-hidden className="relative size-2.5 before:absolute before:inset-x-[4px] before:inset-y-0 before:bg-white after:absolute after:inset-x-0 after:inset-y-[4px] after:bg-white" />{u.callsign.replace(/^SAR-/, "")}
            </span>
          </Marker>
        ); })}
        {runners.map((r) => {
          const spot = spotOf(r, spots);
          if (!spot) return null;
          const on = r.id === selected;
          return (
            <Marker key={r.id} longitude={spot[0]} latitude={spot[1]} opacityWhenCovered="0.35" style={{ zIndex: on ? 7 : r.mark === "critical" ? 6 : r.mark === "warn" ? 5 : r.mark === "lost" ? 4 : 3 }}>
              <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(r.id); }} onMouseEnter={() => setHovered(r.id)} onMouseLeave={() => setHovered(null)} onFocus={(e) => { if (e.target.matches(":focus-visible")) setHovered(r.id); }} onBlur={() => setHovered(null)}
                aria-pressed={on} aria-label={`${r.name}, ${r.bib}, km ${formatKm(r.distance)}, ${MARKS[r.mark].label.toLowerCase()}`} className="relative grid size-7 place-items-center">
                <span className={cn("block border-2 border-white shadow-[0_0_0_1px_rgb(22_36_31/0.55)]", MARKS[r.mark].shape, on && "ring-4 ring-ink")} />
                {(on || r.mark === "critical" || close || names) && r !== carded && <span className="pointer-events-none absolute top-full left-1/2 -mt-0.5 -translate-x-1/2 rounded-sm bg-ink/88 px-1.5 py-0.5 text-xs font-bold whitespace-nowrap text-white">{r.name}</span>}
              </button>
            </Marker>
          );
        })}
        {at && <Marker longitude={at.lng} latitude={at.lat} style={{ zIndex: 8, pointerEvents: "none" }}><span className="block size-5 rounded-full border-4 border-ink bg-white" /></Marker>}
        {carded && cardAt && (
          <Popup key={carded.id} longitude={cardAt[0]} latitude={cardAt[1]} offset={18} closeButton={false} closeOnClick={false} focusAfterOpen={false} maxWidth="17rem" className="card" style={{ zIndex: 9, pointerEvents: "none" }}>{runnerCard(carded.id)}</Popup>
        )}
        {shownPlace && (
          <Popup key={`place-${shownPlace.key}`} longitude={shownPlace.lng} latitude={shownPlace.lat} offset={16} closeButton={false} closeOnClick={false} focusAfterOpen={false} maxWidth="19rem" className="card" style={{ zIndex: 10 }}>
            <div className="space-y-3">{shownPlace.stations.map((s) => <div key={s.id}>{stationCard(s)}</div>)}</div>
          </Popup>
        )}
        <NavigationControl position="top-right" visualizePitch />
        <ScaleControl position="bottom-right" />
      </MapView>
      </div>

      <div className="absolute top-3 left-3 flex flex-wrap gap-2 pr-14">
        <Button type="button" size="sm" variant="outline" onClick={() => showAll(flat, 1500)}>Whole course</Button>
        <Button type="button" size="sm" variant="outline" aria-pressed={flat} onClick={() => { showAll(!flat, 1200); setFlat(!flat); }}>{flat ? "Tilt" : "From above"}</Button>
        <Button type="button" size="sm" variant="outline" aria-pressed={names} onClick={() => setNames(!names)}>{names ? "Hide names" : "Show names"}</Button>
      </div>
      <div className="absolute top-15 left-3 rounded-md bg-paper/92 px-3 py-2 text-xs max-sm:hidden">
        <p className="mb-1 font-bold">Steepness of the course</p>
        <ul>{STEEPNESS.map((s) => <li key={s.label} className="num flex items-center gap-2 leading-5"><span className="h-1.5 w-6 rounded-full" style={{ background: s.color }} aria-hidden />{s.label}</li>)}</ul>
        {(ahead || gaps.length > 0) && (
          <ul className="mt-1.5 border-t pt-1.5 leading-5">
            {ahead && <li className="flex items-center gap-2"><span aria-hidden className="w-6 border-t-4 border-dotted border-ink" />Expected way ahead</li>}
            {ahead?.probably && <li className="flex items-center gap-2"><span aria-hidden className="h-2 w-6 rounded-full bg-[#d97a00]/45" />Likely place now</li>}
            {gaps.length > 0 && <li className="flex items-center gap-2"><span aria-hidden className="w-6 border-t-4 border-dashed border-[#d97a00]" />Filled in after a dead zone</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
export default memo(RaceMap);
