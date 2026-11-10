/**
 * Where a site is. On the site page it is one slim line in the summary card (address, where the units are,
 * Directions); the full map, with the route from your hotel or from where you are, opens on demand.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, Crosshair, ExternalLink, Map as MapIcon, MapPin, Navigation, Pencil, Route, Share2, X } from 'lucide-react';
import {
  directionsUrl, distanceKm, isShortMapsLink, mapsTarget, parseMapsCoords, placeUrl, type Building,
} from '@think/shared';
import { saveSiteLocation } from '../lib/store.ts';
import { Button, cx, Field, Sheet, useToast } from './ui.tsx';

const FROM_KEY = 'think.routeFrom';
const readFrom = () => { try { return localStorage.getItem(FROM_KEY) ?? ''; } catch { return ''; } };
const keepFrom = (v: string) => { try { if (v) localStorage.setItem(FROM_KEY, v); else localStorage.removeItem(FROM_KEY); } catch { /* private mode */ } };

const fmtKm = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`);
const placesOf = (b: Building) => (b.placement ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
const fallbackOf = (b: Building) => [b.name, b.address || b.city].filter(Boolean).join(', ');

type Start = { kind: 'none' } | { kind: 'me' } | { kind: 'text'; text: string };

/** One slim line at the foot of the site's summary card. */
export function SiteLocation({ building, canEdit }: { building: Building; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const geo = building.geo ?? null;
  const has = !!(geo || building.address);
  const target = mapsTarget(geo, fallbackOf(building));
  const places = placesOf(building);

  if (!has && !canEdit) return null;
  return (
    <div data-site-location className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t-[0.5px] border-black/[.08] bg-white px-4 py-3.5 sm:px-5">
      {has ? (
        <>
          <button type="button" onClick={() => setMapOpen(true)} className="flex min-w-0 flex-1 basis-[260px] items-center gap-3 text-left" aria-label="Open the map">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-brand-50 text-brand-600"><MapPin className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold text-slate-900" title={building.address || geo?.query || ''}>{building.address || geo?.query}</span>
              <span className="block truncate text-[13.5px] text-slate-500">{places.length ? `Units: ${places.join(' · ')}` : 'Map and route from your hotel'}</span>
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" icon={<MapIcon className="h-4 w-4" />} onClick={() => setMapOpen(true)}>Map</Button>
            <a href={directionsUrl(target)} target="_blank" rel="noopener noreferrer">
              <Button size="sm" variant="primary" icon={<Navigation className="h-4 w-4" />}>Directions</Button>
            </a>
            {canEdit && <button type="button" onClick={() => setEditing(true)} aria-label="Edit location"
              className="grid h-9 w-9 place-items-center rounded-full text-slate-400 transition hover:bg-black/[.06] hover:text-slate-700"><Pencil className="h-4 w-4" /></button>}
          </div>
        </>
      ) : (
        <button type="button" data-add-location onClick={() => setEditing(true)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] border border-dashed border-brand-300 bg-brand-50 text-brand-600"><MapPin className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold text-brand-700">Add the office on Google Maps</span>
            <span className="block truncate text-[13.5px] text-slate-500">Paste its link once. Everyone gets the map, the route and navigation.</span>
          </span>
        </button>
      )}
      {has && <MapSheet open={mapOpen} onClose={() => setMapOpen(false)} building={building} onEdit={canEdit ? () => { setMapOpen(false); setEditing(true); } : undefined} />}
      <LocationSheet open={editing} onClose={() => setEditing(false)} building={building} />
    </div>
  );
}

/** The full map: route from a typed place (remembered on this device) or from where you are, live distance, navigation, share. */
function MapSheet({ open, onClose, building, onEdit }: { open: boolean; onClose: () => void; building: Building; onEdit?: () => void }) {
  const toast = useToast();
  const geo = building.geo ?? null;
  const fallback = fallbackOf(building);
  const target = mapsTarget(geo, fallback);
  const pin = geo?.lat != null && geo.lng != null ? { lat: geo.lat, lng: geo.lng } : null;
  const places = placesOf(building);

  const [start, setStart] = useState<Start>({ kind: 'none' });
  const [fromText, setFromText] = useState(readFrom);
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [meFixed, setMeFixed] = useState<{ lat: number; lng: number } | null>(null); // the route uses the first fix; the distance stays live
  const [locating, setLocating] = useState(false);
  const watch = useRef<number | null>(null);
  const stopWatch = () => { if (watch.current != null) { navigator.geolocation?.clearWatch(watch.current); watch.current = null; } };
  useEffect(() => { if (!open) { stopWatch(); setStart({ kind: 'none' }); setMeFixed(null); setLocating(false); } }, [open]);
  useEffect(() => stopWatch, []);

  const useMyLocation = () => {
    if (!('geolocation' in navigator)) { toast('This browser cannot share your location', 'err'); return; }
    setLocating(true);
    stopWatch();
    watch.current = navigator.geolocation.watchPosition(
      (p) => {
        const here = { lat: p.coords.latitude, lng: p.coords.longitude };
        setMe(here); setMeFixed((f) => f ?? here); setLocating(false); setStart({ kind: 'me' });
      },
      (e) => {
        setLocating(false);
        toast(e.code === e.PERMISSION_DENIED ? 'Allow location for this site in your browser to see the route from you' : 'Could not find where you are. Type a place instead.', 'err');
      },
      { enableHighAccuracy: false, maximumAge: 30_000, timeout: 15_000 },
    );
  };
  const routeFromText = () => { const t = fromText.trim(); if (!t) return; keepFrom(t); stopWatch(); setStart({ kind: 'text', text: t }); };
  const clearRoute = () => { stopWatch(); setStart({ kind: 'none' }); setMeFixed(null); };

  const origin = start.kind === 'me' && meFixed ? `${meFixed.lat},${meFixed.lng}` : start.kind === 'text' ? start.text : '';
  const embed = origin
    ? `https://maps.google.com/maps?${new URLSearchParams({ saddr: origin, daddr: target, output: 'embed' })}`
    : `https://maps.google.com/maps?${new URLSearchParams({ q: target, z: '16', output: 'embed' })}`;
  const away = start.kind === 'me' && me && pin ? distanceKm(me, pin) : null;
  const navUrl = directionsUrl(target, start.kind === 'text' ? start.text : undefined);

  const share = async () => {
    const text = `${building.name}, ${building.city}${building.address ? `\n${building.address}` : ''}${places.length ? `\nUnits: ${places.join('; ')}` : ''}`;
    const url = placeUrl(geo, fallback);
    try { if (navigator.share) { await navigator.share({ title: building.name, text, url }); return; } } catch { return; /* closed the share sheet */ }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank', 'noopener');
  };

  return (
    <Sheet open={open} onClose={onClose} wide="xl"
      title={<span className="flex items-baseline gap-2">{building.name}<span className="text-[15px] font-medium tracking-normal text-slate-500">{building.city}</span></span>}
      footer={<>
        <a href={navUrl} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1">
          <Button variant="primary" className="w-full" icon={<Navigation className="h-4 w-4" />}>
            <span className="truncate">Start navigation{start.kind === 'text' ? ` from ${start.text.split(',')[0]}` : ''}</span>
          </Button>
        </a>
        <Button icon={<Share2 className="h-4 w-4" />} onClick={share} aria-label="Share location"><span className="hidden sm:inline">Share</span></Button>
        <a href={placeUrl(geo, fallback)} target="_blank" rel="noopener noreferrer" aria-label="Open in Google Maps">
          <Button icon={<ExternalLink className="h-4 w-4" />}><span className="hidden sm:inline">Google Maps</span></Button>
        </a>
      </>}>
      <div className="relative -mx-5 h-[40dvh] min-h-[240px] bg-slate-100 sm:mx-0 sm:h-[46dvh] sm:overflow-hidden sm:rounded-[18px]">
        <iframe key={embed} title={`Map of ${building.name}`} src={embed} loading="lazy" allowFullScreen
          referrerPolicy="no-referrer-when-downgrade" className="absolute inset-0 h-full w-full border-0" />
      </div>

      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[13px] font-semibold text-slate-500">
            <span>Route from</span>
            {start.kind !== 'none' && <button type="button" onClick={clearRoute} className="inline-flex items-center gap-1 hover:text-slate-800"><X className="h-3.5 w-3.5" />Clear</button>}
          </div>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); routeFromText(); }}>
            <input className="input min-w-0 flex-1" value={fromText} onChange={(e) => setFromText(e.target.value)} placeholder="Your hotel, station or area" aria-label="Route from" />
            <Button type="submit" icon={<Route className="h-4 w-4" />} disabled={!fromText.trim()}>Route</Button>
          </form>
          <button type="button" onClick={useMyLocation} disabled={locating}
            className={cx('mt-2 inline-flex items-center gap-1.5 text-[14px] font-semibold', start.kind === 'me' ? 'text-emerald-700' : 'text-brand-700 hover:underline')}>
            {start.kind === 'me' ? <Check className="h-4 w-4" /> : <Crosshair className="h-4 w-4" />}
            {locating ? 'Finding you…' : start.kind === 'me' ? 'Route from where you are' : 'Use where I am now'}
          </button>
          {start.kind !== 'none' && (
            <p data-route-note className="mt-1.5 text-[13.5px] leading-snug text-slate-500">
              {away != null ? <><b className="text-slate-900">{fmtKm(away)}</b> away in a straight line, updating as you move. </> : null}
              Driving time and distance are on the map.
            </p>
          )}
        </div>
        <div className="min-w-0">
          {building.address && <><div className="mb-1 text-[13px] font-semibold text-slate-500">Address</div><div className="text-[15px] leading-snug text-slate-800">{building.address}</div></>}
          {places.length > 0 && (
            <div className={building.address ? 'mt-3' : ''}>
              <div className="mb-1 text-[13px] font-semibold text-slate-500">Where the units are</div>
              <ul className="space-y-0.5">{places.map((p) => <li key={p} className="flex items-start gap-2 text-[15px] leading-snug"><span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />{p}</li>)}</ul>
            </div>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className="mt-3 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-500 hover:text-slate-800">
              <Pencil className="h-3.5 w-3.5" />{geo?.exact ? 'Edit location' : 'Pin the exact building (paste its Google Maps link)'}
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function LocationSheet({ open, onClose, building }: { open: boolean; onClose: () => void; building: Building }) {
  const toast = useToast();
  const [link, setLink] = useState('');
  const [address, setAddress] = useState('');
  const [placement, setPlacement] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setLink(building.geo?.mapsUrl ?? '');
    setAddress(building.address ?? '');
    setPlacement(building.placement ?? '');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const l = link.trim();
  const pin = parseMapsCoords(l);
  const short = isShortMapsLink(l);
  let host = '';
  try { host = new URL(l).hostname; } catch { /* not a URL */ }
  const linkBad = !!l && !pin && !short && !/google\.|goo\.gl/i.test(host);
  const search = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([building.name, address || building.city].filter(Boolean).join(', '))}`;

  const save = async () => {
    if (linkBad) return;
    setBusy(true);
    try {
      await saveSiteLocation(building, { mapsUrl: l, address, placement });
      toast(short ? 'Saved. The pin is read from the link once you are online.' : 'Location saved');
      onClose();
    } catch (e) { toast((e as Error).message, 'err'); } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Office location"
      footer={<Button variant="primary" className="flex-1" disabled={busy || linkBad} onClick={save}>Save location</Button>}>
      <div className="-mt-1 mb-4 text-[15px] text-slate-500">{building.name} · {building.city}</div>
      <div className="space-y-4">
        <Field label="Google Maps link" error={linkBad ? 'Paste the link from Google Maps (Share, then Copy link)' : undefined}
          hint={<>Open the office in Google Maps, tap <b>Share</b>, then <b>Copy link</b>, and paste it here. <a href={search} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-700 underline">Find it on Google Maps</a></>}>
          <input autoFocus className={cx('input', linkBad && 'input-error')} inputMode="url" autoComplete="off" placeholder="https://maps.app.goo.gl/…" value={link} onChange={(e) => setLink(e.target.value)} />
        </Field>
        {l && !linkBad && (
          <div className="-mt-2 flex items-center gap-1.5 text-[13px] font-medium text-emerald-700">
            <Check className="h-4 w-4" />{pin ? `Pin found (${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})` : 'Google Maps link. The pin is read from it when you save.'}
          </div>
        )}
        <Field label="Address" hint="Used for the map if there is no link, and in the visit email.">
          <textarea className="input min-h-[72px]" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Building, street, area, city, PIN" />
        </Field>
        <Field label="Where the units are kept" hint="One place per line, e.g. Level 1 – outside Medical Room.">
          <textarea className="input min-h-[96px]" rows={3} value={placement} onChange={(e) => setPlacement(e.target.value)} placeholder={'Ground floor – reception\nLevel 4 – east wing, outside Medical Room'} />
        </Field>
      </div>
    </Sheet>
  );
}
