/**
 * Every site on one map. Each pin shows how many units are still to inspect (green tick when all are done, red ring
 * when something is "do not use"). Tap a pin for the site card; "Near me" shows where you are and the closest sites.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ChevronRight, Crosshair, Navigation, X } from 'lucide-react';
import { directionsUrl, distanceKm, mapsTarget, type Building } from '@think/shared';
import { fmtKm, locateMe, useMyFix } from '../lib/nearMe.ts';
import { TILE_ATTRIBUTION, TILE_URL } from './MiniMap.tsx';
import { Bar, Button, cx, useToast } from './ui.tsx';

export type MapSite = { building: Building; lat: number; lng: number; total: number; todo: number; outOfService: number; compliance: number };

const pinHtml = (s: MapSite, on: boolean) => {
  const done = s.todo === 0;
  return `<div class="tm-pin ${done ? 'tm-done' : ''} ${s.outOfService ? 'tm-oos' : ''} ${on ? 'tm-on' : ''}"><span>${done ? '✓' : s.todo}</span></div>`;
};

export default function SitesMap({ sites, focusKey }: { sites: MapSite[]; focusKey: string }) {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const meLayer = useRef<L.LayerGroup | null>(null);
  const [sel, setSelRaw] = useState<string | null>(null);
  const [pick, setPick] = useState<MapSite[] | null>(null); // sites at the same spot (e.g. blocks of one campus)
  const setSel = (id: string | null) => { setSelRaw(id); setPick(null); };
  const [locating, setLocating] = useState(false);
  const fix = useMyFix();
  const selected = sites.find((s) => s.building.id === sel) ?? null;

  useEffect(() => {
    if (!box.current || map.current) return;
    const m = L.map(box.current, { zoomControl: false, attributionControl: true, tap: true } as L.MapOptions).setView([20.6, 78.9], 5);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(m);
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    m.attributionControl.setPrefix(false);
    m.on('click', () => setSel(null));
    layer.current = L.layerGroup().addTo(m);
    meLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  // Pins. Sites that would sit on top of each other at this zoom become one bubble ("7 sites"); tap it to zoom in.
  const [zoomTick, setZoomTick] = useState(0);
  useEffect(() => { const m = map.current; if (!m) return; const f = () => setZoomTick((t) => t + 1); m.on('zoomend', f); return () => { m.off('zoomend', f); }; }, []);
  useEffect(() => {
    const g = layer.current, m = map.current; if (!g || !m) return;
    g.clearLayers();
    const groups: { pt: L.Point; items: MapSite[] }[] = [];
    for (const s of [...sites].sort((a, b) => b.todo - a.todo)) {
      const pt = m.latLngToLayerPoint([s.lat, s.lng]);
      const near = s.building.id === sel ? null : groups.find((c) => !c.items.some((i) => i.building.id === sel) && c.pt.distanceTo(pt) < 42);
      if (near) near.items.push(s); else groups.push({ pt, items: [s] });
    }
    for (const c of groups) {
      if (c.items.length === 1) {
        const s = c.items[0], on = s.building.id === sel;
        L.marker([s.lat, s.lng], {
          icon: L.divIcon({ className: '', html: pinHtml(s, on), iconSize: [0, 0] }),
          title: s.building.name, riseOnHover: true, zIndexOffset: on ? 1000 : s.todo, keyboard: true,
        }).on('click', () => setSel(s.building.id)).addTo(g);
        continue;
      }
      const todo = c.items.reduce((n, s) => n + s.todo, 0);
      const oos = c.items.some((s) => s.outOfService);
      const bounds = L.latLngBounds(c.items.map((s) => [s.lat, s.lng] as [number, number]));
      const center = bounds.getCenter();
      L.marker(center, {
        icon: L.divIcon({ className: '', html: `<div class="tm-pin tm-group ${todo ? '' : 'tm-done'} ${oos ? 'tm-oos' : ''}"><span>${todo || '✓'}</span><small>${c.items.length} sites</small></div>`, iconSize: [0, 0] }),
        title: c.items.map((s) => s.building.name).join(', '), riseOnHover: true, zIndexOffset: 500 + todo, keyboard: true,
      }).on('click', () => {
        const sameSpot = bounds.getNorthEast().distanceTo(bounds.getSouthWest()) < 30;
        if (sameSpot || m.getZoom() >= 17) { setSelRaw(null); setPick([...c.items].sort((a, b) => a.building.name.localeCompare(b.building.name))); return; }
        m.fitBounds(bounds.pad(0.4), { maxZoom: 17 });
      }).addTo(g);
    }
  }, [sites, sel, zoomTick]);

  // Fit to the sites shown whenever the city filter changes
  useEffect(() => {
    const m = map.current; if (!m || !sites.length) return;
    const b = L.latLngBounds(sites.map((s) => [s.lat, s.lng] as [number, number]));
    m.fitBounds(b.pad(0.15), { maxZoom: 15, animate: false });
    setSel(null);
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where I am
  useEffect(() => {
    const g = meLayer.current; if (!g) return;
    g.clearLayers();
    if (fix) L.marker([fix.lat, fix.lng], { icon: L.divIcon({ className: '', html: '<div class="tm-me"></div>', iconSize: [0, 0] }), interactive: false, zIndexOffset: 2000 }).addTo(g);
  }, [fix]);

  const nearMe = async () => {
    setLocating(true);
    const f = await locateMe();
    setLocating(false);
    if (!f) { toast('Allow location for this site in your browser to see the sites near you', 'err'); return; }
    const near = [...sites].sort((a, b) => distanceKm(f, a) - distanceKm(f, b)).slice(0, 3);
    const b = L.latLngBounds([[f.lat, f.lng], ...near.map((s) => [s.lat, s.lng] as [number, number])]);
    map.current?.fitBounds(b.pad(0.25), { maxZoom: 15 });
    if (near[0]) setSel(near[0].building.id);
  };

  const away = selected && fix ? distanceKm(fix, selected) : null;
  return (
    <div className="relative h-[62dvh] min-h-[380px] overflow-hidden rounded-[22px] bg-[#eef0ec] shadow-card ring-1 ring-black/[.06] sm:h-[68dvh]" data-sites-map>
      <div ref={box} className="absolute inset-0 z-0" />
      <button type="button" onClick={nearMe} disabled={locating} data-near-me
        className="absolute right-3 top-3 z-[500] flex h-10 items-center gap-1.5 rounded-full bg-white px-3.5 text-[14.5px] font-semibold text-slate-800 shadow-[0_1px_6px_rgb(0_0_0/0.2)] active:scale-95">
        <Crosshair className={cx('h-4 w-4', fix ? 'text-sky-600' : 'text-slate-600')} />{locating ? 'Finding you…' : 'Near me'}
      </button>
      {pick && (
        <div className="absolute inset-x-3 bottom-3 z-[500] max-h-[60%] overflow-y-auto rounded-[20px] bg-white py-2 shadow-[0_6px_28px_rgb(0_0_0/0.22)] sm:left-3 sm:right-auto sm:w-[360px]" data-map-pick>
          <div className="flex items-center justify-between px-4 pb-1 pt-1.5">
            <span className="text-[13px] font-semibold text-slate-500">{pick.length} sites here · pick one</span>
            <button type="button" onClick={() => setPick(null)} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-full bg-black/[.05] text-slate-500"><X className="h-4 w-4" /></button>
          </div>
          {pick.map((s) => (
            <button key={s.building.id} type="button" onClick={() => setSel(s.building.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-black/[.04]">
              <span className="min-w-0 flex-1"><span className="block truncate text-[16px] font-semibold">{s.building.name}</span>
                <span className={cx('block text-[13.5px]', s.todo ? 'text-slate-500' : 'font-medium text-emerald-600')}>{s.todo ? `${s.todo} of ${s.total} to inspect` : 'All done'}</span></span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          ))}
        </div>
      )}
      {selected && (
        <div className="absolute inset-x-3 bottom-3 z-[500] rounded-[20px] bg-white p-4 shadow-[0_6px_28px_rgb(0_0_0/0.22)] sm:left-3 sm:right-auto sm:w-[360px]" data-map-card>
          <button type="button" onClick={() => setSel(null)} aria-label="Close" className="absolute right-2.5 top-2.5 grid h-8 w-8 place-items-center rounded-full bg-black/[.05] text-slate-500"><X className="h-4 w-4" /></button>
          <div className="pr-9 text-[18px] font-bold leading-tight tracking-[-0.01em]">{selected.building.name}</div>
          <div className="mt-0.5 text-[14px] text-slate-500">{selected.building.city}{away != null ? <> · <b className="text-slate-700">{fmtKm(away)} away</b></> : null}</div>
          <div className="mt-2.5 flex items-center gap-2 text-[14px]">
            <span className="w-16 shrink-0"><Bar value={selected.compliance} tone="brand" /></span>
            <span className={cx('tabular', selected.todo === 0 ? 'font-semibold text-emerald-600' : 'text-slate-600')}>{selected.todo === 0 ? 'All done' : `${selected.todo} of ${selected.total} to inspect`}</span>
            {selected.outOfService > 0 && <span className="rounded-full bg-rose-500/[.12] px-2 py-0.5 text-[12px] font-semibold text-rose-600">{selected.outOfService} do not use</span>}
          </div>
          <div className="mt-3 flex gap-2">
            <Link to={`/sites/${selected.building.id}`} className="flex-1"><Button variant="primary" className="w-full">Open site<ChevronRight className="h-4 w-4" /></Button></Link>
            <a href={directionsUrl(mapsTarget(selected.building.geo, `${selected.building.name}, ${selected.building.address || selected.building.city}`))} target="_blank" rel="noopener noreferrer">
              <Button icon={<Navigation className="h-4 w-4" />}>Directions</Button>
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

/** Sites nearest first, for the list under the map when we know where you are. */
export function useNearest(sites: MapSite[]) {
  const fix = useMyFix();
  return useMemo(() => (fix ? new Map(sites.map((s) => [s.building.id, distanceKm(fix, s)])) : null), [fix, sites]);
}
