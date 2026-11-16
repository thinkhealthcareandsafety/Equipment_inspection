/**
 * Where the phone is, shared by every map in the app. Never asks on its own: it reads the position silently only when
 * the browser already has permission, and asks only when someone taps a "near me" / "from where I am" button.
 */
import { useEffect, useState } from 'react';

export type Fix = { lat: number; lng: number; at: number };
const KEY = 'think.lastFix';
const FRESH = 10 * 60_000;

let last: Fix | null = (() => { try { const f = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Fix | null; return f && Date.now() - f.at < FRESH ? f : null; } catch { return null; } })();
const subs = new Set<(f: Fix | null) => void>();
const publish = (f: Fix) => { last = f; try { sessionStorage.setItem(KEY, JSON.stringify(f)); } catch { /* private mode */ } subs.forEach((s) => s(f)); };

let silentTried = false;
async function trySilently() {
  if (silentTried || last || !('geolocation' in navigator) || !navigator.permissions?.query) return;
  silentTried = true;
  try {
    const st = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
    if (st.state !== 'granted') return;
    navigator.geolocation.getCurrentPosition((p) => publish({ lat: p.coords.latitude, lng: p.coords.longitude, at: Date.now() }), () => {}, { maximumAge: 120_000, timeout: 15_000 });
  } catch { /* old browser */ }
}

/** Asks for the position (shows the browser prompt the first time). Resolves null when refused or unavailable. */
export function locateMe(): Promise<Fix | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => { const f = { lat: p.coords.latitude, lng: p.coords.longitude, at: Date.now() }; publish(f); resolve(f); },
      (e) => resolve(e.code === e.PERMISSION_DENIED ? null : last),
      { enableHighAccuracy: false, maximumAge: 60_000, timeout: 15_000 },
    );
  });
}

/** The last known position, if the browser already allows it. */
export function useMyFix(): Fix | null {
  const [fix, setFix] = useState<Fix | null>(last);
  useEffect(() => { subs.add(setFix); void trySilently(); return () => { subs.delete(setFix); }; }, []);
  return fix;
}

export const fmtKm = (km: number) => (km < 1 ? `${Math.max(50, Math.round(km * 1000 / 50) * 50)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`);
