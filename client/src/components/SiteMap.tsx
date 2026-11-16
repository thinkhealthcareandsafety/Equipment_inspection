/**
 * Where a site is.
 *  - On the site page: one row with a small map, the building, how far it is, and Directions.
 *  - Tap it: the map sheet. Red pin on the building, Map / Satellite, route from where you are or from your hotel
 *    (remembered), live distance, the address (copy), where the units are kept, call the site contact, navigate, share.
 */
import { useEffect, useRef, useState } from 'react';
import { BedDouble, Check, Copy, Crosshair, ExternalLink, MapPin, Navigation, Pencil, Phone, Plus, Share2, X } from 'lucide-react';
import {
  directionsUrl, distanceKm, isShortMapsLink, mapEmbedUrl, mapsTarget, parseMapsCoords, pinOf, placeUrl, splitAddress, type Building,
} from '@think/shared';
import { saveSiteLocation } from '../lib/store.ts';
import { fmtKm, locateMe, useMyFix } from '../lib/nearMe.ts';
import { MiniMap } from './MiniMap.tsx';
import { Button, cx, Field, Sheet, useToast } from './ui.tsx';

const FROM_KEY = 'think.routeFromList';
const readFrom = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(FROM_KEY) ?? 'null') as string[] | null;
    if (Array.isArray(list)) return list.filter((s) => typeof s === 'string' && s.trim()).slice(0, 3);
    const old = localStorage.getItem('think.routeFrom'); // the single place the first version remembered
    return old ? [old] : [];
  } catch { return []; }
};
const keepFrom = (v: string) => {
  const list = [v, ...readFrom().filter((x) => x.toLowerCase() !== v.toLowerCase())].slice(0, 3);
  try { localStorage.setItem(FROM_KEY, JSON.stringify(list)); } catch { /* private mode */ }
  return list;
};

const placesOf = (b: Building) => (b.placement ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
const fallbackOf = (b: Building) => [b.name, b.address || b.city].filter(Boolean).join(', ');
/** Building name and area for the row: from the typed address, else from the map search text. */
const labelOf = (b: Building) => {
  const s = splitAddress(b.address || b.geo?.query || '');
  return { title: s.title || b.name, rest: s.rest || b.city };
};

/** The location row at the foot of the site's summary card. */
export function SiteLocation({ building, canEdit }: { building: Building; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const fix = useMyFix();
  const geo = building.geo ?? null;
  const pin = pinOf(geo);
  const has = !!(geo || building.address);
  const { title, rest } = labelOf(building);
  const away = fix && pin ? distanceKm(fix, pin) : null;

  if (!has && !canEdit) return null;
  return (
    <div data-site-location className="border-t-[0.5px] border-black/[.08] bg-white">
      {has ? (
        <div className="flex items-center gap-3 px-4 py-3 sm:px-5">
          <button type="button" onClick={() => setMapOpen(true)} data-open-map aria-label={`Map of ${building.name}`}
            className="group flex min-w-0 flex-1 items-center gap-3 text-left active:opacity-80">
            {pin
              ? <MiniMap lat={pin.lat} lng={pin.lng} size={56} className="rounded-[14px]" />
              : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[14px] bg-brand-50 text-brand-600"><MapPin className="h-6 w-6" /></span>}
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-[15.5px] font-semibold leading-snug text-slate-900 group-hover:underline">{title}</span>
              <span className="block truncate text-[13.5px] leading-snug text-slate-500">
                {away != null ? <b className="font-semibold text-slate-700">{fmtKm(away)} away · </b> : null}{rest}
              </span>
            </span>
          </button>
          <a href={directionsUrl(mapsTarget(geo, fallbackOf(building)))} target="_blank" rel="noopener noreferrer" data-directions aria-label="Directions"
            className="flex shrink-0 flex-col items-center gap-1 text-[12px] font-semibold text-brand-700 active:scale-95 sm:flex-row sm:gap-1.5 sm:rounded-full sm:bg-brand-600 sm:px-4 sm:py-2 sm:text-[14px] sm:text-white">
            <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-600 text-white shadow-[0_2px_8px_rgb(13_143_122/0.35)] sm:h-auto sm:w-auto sm:bg-transparent sm:shadow-none"><Navigation className="h-5 w-5 sm:h-4 sm:w-4" /></span>
            Directions
          </a>
        </div>
      ) : (
        <button type="button" data-add-location onClick={() => setEditing(true)} className="flex w-full items-center gap-3 px-4 py-3 text-left sm:px-5">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[14px] border border-dashed border-brand-300 bg-brand-50 text-brand-600"><MapPin className="h-6 w-6" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15.5px] font-semibold text-brand-700">Add the office location</span>
            <span className="block truncate text-[13.5px] text-slate-500">Paste its Google Maps link once. Everyone gets the map and directions.</span>
          </span>
        </button>
      )}
      {has && <MapSheet open={mapOpen} onClose={() => setMapOpen(false)} building={building} onEdit={canEdit ? () => { setMapOpen(false); setEditing(true); } : undefined} />}
      <LocationSheet open={editing} onClose={() => setEditing(false)} building={building} />
    </div>
  );
}

type Start = { kind: 'none' } | { kind: 'me' } | { kind: 'text'; text: string };

/** The full map. */
export function MapSheet({ open, onClose, building, onEdit }: { open: boolean; onClose: () => void; building: Building; onEdit?: () => void }) {
  const toast = useToast();
  const geo = building.geo ?? null;
  const fallback = fallbackOf(building);
  const target = mapsTarget(geo, fallback);
  const pin = pinOf(geo);
  const places = placesOf(building);
  const { title, rest } = labelOf(building);
  const contact = (building.contacts ?? []).find((c) => c.phone) ?? null;

  const [satellite, setSatellite] = useState(false);
  const [start, setStart] = useState<Start>({ kind: 'none' });
  const [recent, setRecent] = useState<string[]>(readFrom);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [meFixed, setMeFixed] = useState<{ lat: number; lng: number } | null>(null); // the route uses the first fix; the distance stays live
  const [locating, setLocating] = useState(false);
  const watch = useRef<number | null>(null);
  const stopWatch = () => { if (watch.current != null) { navigator.geolocation?.clearWatch(watch.current); watch.current = null; } };
  useEffect(() => { if (!open) { stopWatch(); setStart({ kind: 'none' }); setMeFixed(null); setLocating(false); setTyping(false); } }, [open]);
  useEffect(() => stopWatch, []);

  const fromMe = async () => {
    if (start.kind === 'me') { clear(); return; }
    if (!('geolocation' in navigator)) { toast('This phone cannot share its location here', 'err'); return; }
    setLocating(true); setTyping(false);
    const first = await locateMe();
    setLocating(false);
    if (!first) { toast('Allow location for this site in your browser, or tap your hotel instead', 'err'); return; }
    setMe(first); setMeFixed(first); setStart({ kind: 'me' });
    stopWatch();
    watch.current = navigator.geolocation.watchPosition((p) => setMe({ lat: p.coords.latitude, lng: p.coords.longitude }), () => {}, { maximumAge: 30_000 });
  };
  const fromText = (t: string) => { const v = t.trim(); if (!v) return; setRecent(keepFrom(v)); stopWatch(); setStart({ kind: 'text', text: v }); setTyping(false); setText(''); };
  const clear = () => { stopWatch(); setStart({ kind: 'none' }); setMeFixed(null); };

  const origin = start.kind === 'me' && meFixed ? `${meFixed.lat},${meFixed.lng}` : start.kind === 'text' ? start.text : '';
  const embed = mapEmbedUrl({ geo, fallback, origin: origin || undefined, satellite });
  const away = start.kind === 'me' && me && pin ? distanceKm(me, pin) : null;
  const navUrl = directionsUrl(target, start.kind === 'text' ? start.text : undefined);

  const share = async () => {
    const msg = `${building.name}, ${building.city}${building.address ? `\n${building.address}` : ''}${places.length ? `\nUnits: ${places.join('; ')}` : ''}`;
    const url = placeUrl(geo, fallback);
    try { if (navigator.share) { await navigator.share({ title: building.name, text: msg, url }); return; } } catch { return; /* closed the share sheet */ }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${msg}\n${url}`)}`, '_blank', 'noopener');
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(building.address || geo?.query || fallback); toast('Address copied'); } catch { toast('Could not copy on this browser', 'err'); }
  };

  const chip = (on: boolean) => cx('flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[14.5px] font-semibold ring-1 ring-inset transition active:scale-95',
    on ? 'bg-ink-950 text-white ring-ink-950' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300');

  return (
    <Sheet open={open} onClose={onClose} wide="xl"
      title={<span className="flex items-baseline gap-2">{building.name}<span className="text-[15px] font-medium tracking-normal text-slate-500">{building.city}</span></span>}
      footer={<>
        <a href={navUrl} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1" data-start-nav>
          <Button variant="primary" className="w-full" icon={<Navigation className="h-4 w-4" />}>
            <span className="truncate">{start.kind === 'text' ? `Navigate from ${start.text.split(',')[0]}` : 'Start navigation'}</span>
          </Button>
        </a>
        <Button icon={<Share2 className="h-4 w-4" />} onClick={share} aria-label="Share location"><span className="hidden sm:inline">Share</span></Button>
        <a href={placeUrl(geo, fallback)} target="_blank" rel="noopener noreferrer" aria-label="Open in Google Maps">
          <Button icon={<ExternalLink className="h-4 w-4" />}><span className="hidden sm:inline">Google Maps</span></Button>
        </a>
      </>}>
      <div className="md:grid md:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)] md:gap-5">
        {/* Map */}
        <div data-map-frame className="relative -mx-5 h-[48dvh] min-h-[260px] bg-[#eef0ec] sm:mx-0 sm:overflow-hidden sm:rounded-[18px] md:h-[58dvh]">
          <iframe key={embed} title={`Map of ${building.name}`} src={embed} loading="lazy" allowFullScreen
            referrerPolicy="no-referrer-when-downgrade" className="absolute inset-0 h-full w-full border-0" />
          <div className="absolute right-3 top-3 flex rounded-full bg-white/95 p-[3px] text-[13px] font-semibold shadow-[0_1px_4px_rgb(0_0_0/0.18)] backdrop-blur">
            {(['Map', 'Satellite'] as const).map((m) => (
              <button key={m} type="button" data-map-mode={m} onClick={() => setSatellite(m === 'Satellite')}
                className={cx('h-8 rounded-full px-3 transition', (m === 'Satellite') === satellite ? 'bg-ink-950 text-white' : 'text-slate-600')}>{m}</button>
            ))}
          </div>
          {away != null && (
            <div data-away className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-[14px] shadow-[0_1px_4px_rgb(0_0_0/0.18)] backdrop-blur">
              <span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-60" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-500" /></span>
              <b className="tabular">{fmtKm(away)}</b><span className="text-slate-500">away</span>
            </div>
          )}
        </div>

        <div className="min-w-0">
          {/* Get there */}
          <div className="mt-4 md:mt-0">
            <div className="mb-2 flex items-center justify-between text-[13px] font-semibold text-slate-500">
              <span>Route from</span>
              {start.kind !== 'none' && <button type="button" onClick={clear} className="inline-flex items-center gap-1 hover:text-slate-800"><X className="h-3.5 w-3.5" />Clear</button>}
            </div>
            <div className="scrollbar-none -mx-5 flex gap-2 overflow-x-auto px-5 pb-0.5 sm:mx-0 sm:flex-wrap sm:px-0" data-route-from>
              <button type="button" onClick={fromMe} disabled={locating} className={chip(start.kind === 'me')} data-from-me>
                {start.kind === 'me' ? <Check className="h-4 w-4" /> : <Crosshair className="h-4 w-4" />}{locating ? 'Finding you…' : 'Where I am'}
              </button>
              {recent.map((r) => (
                <button key={r} type="button" onClick={() => (start.kind === 'text' && start.text === r ? clear() : fromText(r))} className={cx(chip(start.kind === 'text' && start.text === r), 'max-w-[220px]')}>
                  <BedDouble className="h-4 w-4 shrink-0" /><span className="truncate">{r.split(',')[0]}</span>
                </button>
              ))}
              {!typing && (
                <button type="button" onClick={() => setTyping(true)} className={cx(chip(false), 'text-brand-700')} data-from-other>
                  <Plus className="h-4 w-4" />{recent.length ? 'Other place' : 'Hotel or place'}
                </button>
              )}
            </div>
            {typing && (
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); fromText(text); }}>
                <input autoFocus className="input min-w-0 flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="Hotel, station or area" aria-label="Route from" enterKeyHint="go" />
                <Button type="submit" variant="primary" disabled={!text.trim()}>Show route</Button>
              </form>
            )}
            <p className="mt-2 text-[13px] leading-snug text-slate-500" data-route-note>
              {start.kind === 'none' ? 'Pick where you start to see the route, drive time and km on the map.'
                : start.kind === 'me' ? 'Route from where you are. The distance updates as you move.'
                  : `Route from ${start.text}. Drive time and km are on the map.`}
            </p>
          </div>

          {/* Details */}
          <div className="mt-4 divide-y divide-black/[.07] overflow-hidden rounded-[16px] bg-black/[.03]">
            <div className="flex items-start gap-3 px-4 py-3">
              <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold leading-snug">{title}</div>
                <div className="text-[14px] leading-snug text-slate-600">{building.address ? (building.address.startsWith(title) ? building.address.slice(title.length).replace(/^[\s,]+/, '') : building.address) || rest : rest}</div>
              </div>
              <button type="button" onClick={copy} aria-label="Copy address" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-black/[.06] hover:text-slate-800"><Copy className="h-4 w-4" /></button>
            </div>
            {places.length > 0 && (
              <div className="px-4 py-3">
                <div className="mb-1 text-[13px] font-semibold text-slate-500">Where the units are</div>
                <ul className="space-y-0.5">{places.map((p) => <li key={p} className="flex items-start gap-2 text-[15px] leading-snug"><span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />{p}</li>)}</ul>
              </div>
            )}
            {contact && (
              <a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-3 px-4 py-3 active:bg-black/[.04]" data-map-call>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-500/[.12] text-emerald-700"><Phone className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold">Call {contact.name}</span><span className="block truncate text-[13px] text-slate-500">{contact.role || 'Site contact'} · {contact.phone}</span></span>
              </a>
            )}
          </div>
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
