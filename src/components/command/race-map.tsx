"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import mlcontour from "maplibre-contour";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import MapView, { Layer, Marker, NavigationControl, ScaleControl, Source, type MapRef } from "react-map-gl/maplibre";
import { Button } from "@/components/ui/button";
import type { Course, Live, Track } from "@/lib/race/command";
import type { Intercept } from "@/lib/race/rescue";
import { cn, formatKm } from "@/lib/utils";
import { markOf, MARKS } from "./marks";
import { AMBER, collection, courseAt, recorded, reliefStyle, RESCUE, ring, slice, STEEPNESS, steepnessLines, way } from "./map-style";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
const dem = new mlcontour.DemSource({ url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", encoding: "terrarium", maxzoom: 13, worker: true });
dem.setupMaplibre(maplibregl);
const STYLE = reliefStyle({ shared: dem.sharedDemProtocolUrl, contours: dem.contourProtocolUrl({ thresholds: { 10: [200, 1000], 12: [100, 500], 13: [50, 250], 15: [20, 100] }, contourLayer: "contours", elevationKey: "ele", levelKey: "level" }) });

/** Where the page scrolls, one finger scrolls it and two move the map. */
const pageScrolls = () => window.matchMedia("(max-width: 1023px)").matches;
const canDraw = () => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } };
export type Focus = { lng: number; lat: number; stamp: number };

function RaceMap({ course, live, track, selected, onSelect, intercepts, scrub, focus }: {
  course: Course; live: Live; track: Track | undefined; selected: string | null; onSelect: (runnerId: string) => void; intercepts: Intercept[]; scrub: number | null; focus: Focus | null;
}) {
  const map = useRef<MapRef>(null);
  const [drawable] = useState(canDraw);
  const [shared] = useState(pageScrolls);
  const [flat, setFlat] = useState(false);
  const { vertices } = course.route;

  const bounds = useMemo(() => vertices.reduce<[number, number, number, number]>(([w, s, e, n], [lng, lat]) => [Math.min(w, lng), Math.min(s, lat), Math.max(e, lng), Math.max(n, lat)], [180, 90, -180, -90]), [vertices]);
  const route = useMemo(() => steepnessLines(vertices, course.route.profile), [vertices, course.route.profile]);
  const fences = useMemo(() => collection(course.stations.map((s) => ring(s, s.radius))), [course.stations]);
  // Only the selected runner's gaps, or everybody's when nobody is selected.
  const gaps = useMemo(() => collection(live.gaps.filter((g) => !selected || g.runnerId === selected).map((g) => slice(vertices, g.from, g.to))), [live.gaps, selected, vertices]);
  const steps = useMemo(() => recorded(selected ? (track?.points ?? []) : []), [track, selected]);
  const ways = useMemo(() => intercepts.map((i) => way(i.path)), [intercepts]);
  const at = scrub === null ? null : courseAt(vertices, scrub);

  // A camp that serves twice is one place on the map, so one marker carries both numbers. It stands beside the place,
  // which the geofence marks, or the runners resting there would cover it.
  const stations = useMemo(() => {
    const places: { lng: number; lat: number; label: string; title: string }[] = [];
    for (const s of course.stations) {
      const label = s.kind === "FINISH" ? "F" : String(s.sequence);
      const same = places.find((p) => Math.hypot(p.lng - s.lng, p.lat - s.lat) < 0.0015);
      if (same) { same.label += ` ${label}`; same.title += ` and ${s.name}, km ${formatKm(s.distance)}`; } else places.push({ lng: s.lng, lat: s.lat, label, title: `${s.name}, km ${formatKm(s.distance)}` });
    }
    return places;
  }, [course.stations]);

  useEffect(() => { if (focus) map.current?.flyTo({ center: [focus.lng, focus.lat], zoom: Math.max(map.current.getZoom(), 13.2), duration: 1800 }); }, [focus]);

  if (!drawable) return <p className="grid h-full place-items-center p-8 text-center text-muted">This browser cannot draw the 3D map because WebGL is off. Everything else on this page works without it.</p>;
  return (
    <div className="relative size-full">
      <MapView ref={map} mapLib={maplibregl} mapStyle={STYLE} initialViewState={{ bounds, fitBoundsOptions: { padding: 50 }, pitch: 52, bearing: -18 }} minZoom={8} maxZoom={16.5} maxPitch={78}
        attributionControl={{ compact: true }} cursor="grab" cooperativeGestures={shared}>
        <Source id="fences" type="geojson" data={fences}>
          <Layer id="fence-fill" type="fill" paint={{ "fill-color": "#8e1f7b", "fill-opacity": 0.16 }} />
          <Layer id="fence-line" type="line" paint={{ "line-color": "#8e1f7b", "line-width": 1.5 }} />
        </Source>
        <Source id="route" type="geojson" data={route} attribution={course.route.attribution}>
          <Layer id="route-casing" type="line" layout={{ "line-join": "round", "line-cap": "round" }} paint={{ "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 14, 9] }} />
          <Layer id="route-line" type="line" layout={{ "line-join": "round", "line-cap": "round" }} paint={{ "line-color": ["match", ["get", "steep"], 0, STEEPNESS[0].color, 1, STEEPNESS[1].color, 2, STEEPNESS[2].color, STEEPNESS[3].color], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2.4, 14, 5.5] }} />
        </Source>
        <Source id="steps" type="geojson" data={steps}>
          <Layer id="steps-line" type="line" layout={{ "line-join": "round", "line-cap": "round" }} paint={{ "line-color": "#16241f", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 3.5] }} />
        </Source>
        <Source id="gaps" type="geojson" data={gaps}>
          <Layer id="gaps-casing" type="line" paint={{ "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 5, 14, 9] }} />
          <Layer id="gaps-line" type="line" paint={{ "line-color": AMBER, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 14, 5.5], "line-dasharray": [1.8, 1.2] }} />
        </Source>
        {/* The quickest unit's way on top, the runner-up's fainter below it. */}
        {[...ways].reverse().map((data, i, all) => {
          const first = i === all.length - 1;
          return (
            <Source key={first ? "first" : "second"} id={`way-${first ? 1 : 2}`} type="geojson" data={data}>
              <Layer id={`way-casing-${first ? 1 : 2}`} type="line" layout={{ "line-join": "round" }} paint={{ "line-color": "#ffffff", "line-width": first ? 8 : 5, "line-opacity": first ? 1 : 0.7 }} />
              <Layer id={`way-line-${first ? 1 : 2}`} type="line" layout={{ "line-join": "round" }} paint={{ "line-color": RESCUE, "line-width": first ? 4.5 : 2.5, "line-opacity": first ? 1 : 0.6 }} />
            </Source>
          );
        })}

        {stations.map((s) => (
          <Marker key={s.title} longitude={s.lng} latitude={s.lat} anchor="right" offset={[-9, 0]} opacityWhenCovered="0.35">
            <span title={s.title} className="num grid h-6 min-w-6 place-items-center rounded-full border-[2.5px] border-course bg-white px-1 text-xs leading-none font-extrabold text-course">{s.label}</span>
          </Marker>
        ))}
        {live.units.map((u) => u.lng !== null && u.lat !== null && (
          <Marker key={u.id} longitude={u.lng} latitude={u.lat} anchor="bottom" offset={[0, -10]} opacityWhenCovered="0.35">
            <span title={`${u.callsign}, ${u.status === "AVAILABLE" ? "available" : "on its way"}`} className={cn("flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-bold text-white", u.status === "AVAILABLE" ? "bg-[#1b5fa8]" : "bg-[#0d3866] ring-2 ring-white")}>
              <span aria-hidden className="relative size-2.5 before:absolute before:inset-x-[4px] before:inset-y-0 before:bg-white after:absolute after:inset-x-0 after:inset-y-[4px] after:bg-white" />{u.callsign.replace(/^SAR-/, "")}
            </span>
          </Marker>
        ))}
        {live.runners.map((r) => {
          if (r.lng === null || r.lat === null) return null;
          const [mark, on] = [markOf(r), r.id === selected];
          return (
            <Marker key={r.id} longitude={r.lng} latitude={r.lat} opacityWhenCovered="0.35" style={{ zIndex: on ? 5 : mark === "critical" ? 4 : mark === "warn" ? 3 : mark === "lost" ? 2 : 1 }}>
              <button type="button" onClick={() => onSelect(r.id)} aria-pressed={on} aria-label={`${r.name}, ${r.bib}, km ${formatKm(r.distance)}, ${MARKS[mark].label.toLowerCase()}`} title={`${r.name}, km ${formatKm(r.distance)}`} className="group relative grid size-7 place-items-center">
                <span className={cn("block border-2 border-white shadow-[0_0_0_1px_rgb(22_36_31/0.55)]", MARKS[mark].shape, on && "ring-4 ring-ink")} />
                {(on || mark === "critical") && <span className="pointer-events-none absolute top-full left-1/2 -translate-x-1/2 rounded-sm bg-ink px-1.5 py-0.5 text-xs font-bold whitespace-nowrap text-white">{r.name}</span>}
              </button>
            </Marker>
          );
        })}
        {at && <Marker longitude={at.lng} latitude={at.lat} style={{ zIndex: 6, pointerEvents: "none" }}><span className="block size-5 rounded-full border-4 border-ink bg-white" /></Marker>}
        <NavigationControl position="top-right" visualizePitch />
        <ScaleControl position="bottom-right" />
      </MapView>

      <div className="absolute top-3 left-3 flex gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => map.current?.fitBounds(bounds, { padding: 50, pitch: flat ? 0 : 52, bearing: flat ? 0 : -18, duration: 1500 })}>Whole course</Button>
        <Button type="button" size="sm" variant="outline" aria-pressed={flat} onClick={() => { map.current?.easeTo({ pitch: flat ? 52 : 0, bearing: flat ? -18 : 0, duration: 800 }); setFlat(!flat); }}>{flat ? "Tilt" : "From above"}</Button>
      </div>
      <dl className="absolute bottom-3 left-3 rounded-md bg-paper/92 px-3 py-2 text-xs max-sm:hidden">
        <dt className="mb-1 font-bold">Steepness of the course</dt>
        {STEEPNESS.map((s) => <dd key={s.label} className="num flex items-center gap-2 leading-5"><span className="h-1.5 w-6 rounded-full" style={{ background: s.color }} aria-hidden />{s.label}</dd>)}
      </dl>
    </div>
  );
}
export default memo(RaceMap);
