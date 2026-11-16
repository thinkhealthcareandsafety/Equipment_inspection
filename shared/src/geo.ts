/** Where a site is, for the map on its page. */
export interface SiteGeo {
  /** Pin. Exact when it came from a Google Maps link someone pasted; approximate when worked out from the address. */
  lat: number | null;
  lng: number | null;
  /** What to search for when there is no exact pin, e.g. the building name and address. */
  query: string;
  /** The Google Maps link someone pasted, kept as given. */
  mapsUrl: string | null;
  exact: boolean;
}

const okLat = (n: number) => Number.isFinite(n) && Math.abs(n) <= 90;
const okLng = (n: number) => Number.isFinite(n) && Math.abs(n) <= 180;
const pair = (a: string, b: string) => { const lat = Number(a), lng = Number(b); return okLat(lat) && okLng(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null; };

/** Reads the pin out of a Google Maps link (or plain "12.93, 77.69"). The place pin (!3d…!4d…) beats the camera centre (@…). */
export function parseMapsCoords(input: string | null | undefined): { lat: number; lng: number } | null {
  if (!input) return null;
  let s = input.trim();
  try { s = decodeURIComponent(s); } catch { /* keep as typed */ }
  const plain = s.match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  if (plain) return pair(plain[1], plain[2]);
  const pin = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (pin) return pair(pin[1], pin[2]);
  const q = s.match(/[?&](?:q|query|ll|destination|daddr|center|sll)=(?:loc:)?\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
  if (q) return pair(q[1], q[2]);
  const at = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (at) return pair(at[1], at[2]);
  return null;
}

/** The place name in a link like /maps/place/Blue+Bay,+Embassy+GolfLinks/… or ?q=Blue+Bay. */
export function parseMapsPlace(input: string | null | undefined): string | null {
  if (!input) return null;
  const m = input.match(/\/maps\/place\/([^/@?]+)/) ?? input.match(/[?&](?:q|query)=([^&]+)/);
  if (!m) return null;
  let v = m[1].replace(/\+/g, ' ');
  try { v = decodeURIComponent(v); } catch { /* keep */ }
  v = v.trim();
  return v && !parseMapsCoords(v) ? v.slice(0, 200) : null;
}

/** Links we accept, and the only hosts the server will follow a short link to. */
export function isMapsHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'maps.app.goo.gl' || h === 'goo.gl' || h === 'g.co' || /(^|\.)google\.(com|co\.in|[a-z]{2,3}(\.[a-z]{2})?)$/.test(h) || h === 'maps.google.com';
}
export function isShortMapsLink(url: string): boolean {
  try { const u = new URL(url); return ['maps.app.goo.gl', 'goo.gl', 'g.co'].includes(u.hostname.toLowerCase()); } catch { return false; }
}

/** Straight-line distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** What Google should look for: the exact pin when we have one, else the address. */
export function mapsTarget(geo: SiteGeo | null | undefined, fallback: string): string {
  if (geo?.exact && geo.lat != null && geo.lng != null) return `${geo.lat},${geo.lng}`;
  return geo?.query || (geo?.lat != null && geo.lng != null ? `${geo.lat},${geo.lng}` : fallback);
}

/** Opens Google Maps (the app on a phone) with turn-by-turn directions; no origin = from where you are. */
export function directionsUrl(target: string, origin?: string): string {
  const p = new URLSearchParams({ api: '1', destination: target, travelmode: 'driving' });
  if (origin?.trim()) p.set('origin', origin.trim()); else p.set('dir_action', 'navigate');
  return `https://www.google.com/maps/dir/?${p}`;
}

/** The pin, exact or worked out from the address; null when there is none. */
export function pinOf(geo: SiteGeo | null | undefined): { lat: number; lng: number } | null {
  return geo?.lat != null && geo.lng != null && Number.isFinite(geo.lat) && Number.isFinite(geo.lng) ? { lat: geo.lat, lng: geo.lng } : null;
}

/**
 * The keyless Google map shown in the app. With a pin it is a clean red marker on the building (a text search covers
 * the pin with a card on a phone); with a starting point it is the driving route, with time and distance on the map.
 */
export function mapEmbedUrl(o: { geo: SiteGeo | null | undefined; fallback: string; origin?: string; satellite?: boolean; zoom?: number }): string {
  const pin = pinOf(o.geo);
  const target = pin ? `${pin.lat},${pin.lng}` : mapsTarget(o.geo, o.fallback);
  const p = new URLSearchParams(o.origin ? { saddr: o.origin, daddr: target } : { q: target, z: String(o.zoom ?? 16) });
  if (o.satellite) p.set('t', 'k');
  p.set('output', 'embed');
  return `https://maps.google.com/maps?${p}`;
}

/** "Salarpuria Sattva Knowledge City (Magma)" and "Raidurg, Hyderabad 500081" out of a long address. */
export function splitAddress(address: string): { title: string; rest: string } {
  const parts = address.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return { title: address.trim(), rest: '' };
  // Skip leading unit / floor bits ("Unit 407", "14th Floor", "Block D") so the title is the building.
  let i = 0;
  while (i < parts.length - 1 && /^(unit|level|floor|tower|wing|block|parcel|plot|sy\.?|no\.?|ground|g\+|\d+(st|nd|rd|th)?\b)/i.test(parts[i])) i++;
  const rest = parts.slice(i + 1).filter((s) => !/^(unit|phase|sy\.|plot|asset|nh-|off |opp |gate )|(mandal|hobli|district|road|rd\.?|village)$/i.test(s));
  return { title: parts[i], rest: rest.slice(-2).join(', ') };
}

export function placeUrl(geo: SiteGeo | null | undefined, fallback: string): string {
  if (geo?.mapsUrl) return geo.mapsUrl;
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: mapsTarget(geo, fallback) })}`;
}
