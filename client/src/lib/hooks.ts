import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { Role, User } from '@think/shared';
import { api, getSession, type Session } from './api.ts';
import { db } from './db.ts';

export function useSession(): Session | null {
  const [s, setS] = useState(getSession);
  useEffect(() => {
    const on = () => setS(getSession());
    window.addEventListener('think-session', on);
    window.addEventListener('storage', on);
    return () => { window.removeEventListener('think-session', on); window.removeEventListener('storage', on); };
  }, []);
  return s;
}

export function useUser(): User {
  const s = useSession();
  if (!s) throw new Error('Not signed in');
  return s.user;
}

export const can = {
  inspect: (r: Role) => r === 'inspector' || r === 'reviewer' || r === 'admin',
  review: (r: Role) => r === 'reviewer' || r === 'admin',
  manageSites: (r: Role) => r !== 'client_admin',
  admin: (r: Role) => r === 'admin',
  team: (r: Role) => r !== 'client_admin',
};

/** Everything the dashboards and reports need, live from IndexedDB. */
export function useAllData() {
  return useLiveQuery(async () => {
    const [clients, buildings, floors, locations, assets, inspections, visits, documents] = await Promise.all([
      db.clients.toArray(), db.buildings.toArray(), db.floors.toArray(), db.locations.toArray(), db.assets.toArray(), db.inspections.toArray(),
      db.visits.toArray(), db.documents.toArray(),
    ]);
    // Closed sites (e.g. Hoysala, PTP) drop out of every list, the schedule and the reports; their own page still opens.
    const closed = new Set(buildings.filter((b) => b.closed).map((b) => b.id));
    const open = <T extends { buildingId: string }>(rows: T[]) => (closed.size ? rows.filter((r) => !closed.has(r.buildingId)) : rows);
    // Metadata only for lists (files stay in IndexedDB until opened).
    return {
      clients, buildings: buildings.filter((b) => !b.closed), closedBuildings: buildings.filter((b) => b.closed),
      floors: open(floors), locations: open(locations), assets: open(assets), inspections: open(inspections), visits: open(visits),
      documents: open(documents.map(({ blob: _b, ...d }) => d)),
    };
  }, []);
}

/** What the server can do (for now: whether it can send email). Asked once per page load; null while unknown or offline. */
let infoPromise: Promise<{ mail: boolean } | null> | null = null;
export function useServerInfo() {
  const [info, setInfo] = useState<{ mail: boolean } | null>(null);
  useEffect(() => {
    infoPromise ??= api<{ mail?: boolean }>('/health').then((r) => ({ mail: !!r.mail })).catch(() => { infoPromise = null; return null; });
    let on = true; void infoPromise.then((r) => on && setInfo(r)); return () => { on = false; };
  }, []);
  return info;
}

/** A tip someone closed stays closed on this device. */
export function useDismissed(key: string): [boolean, () => void] {
  const k = `think.hide.${key}`;
  const read = () => { try { return localStorage.getItem(k) === '1'; } catch { return false; } };
  const [state, setState] = useState(() => ({ k, hidden: read() }));
  const hidden = state.k === k ? state.hidden : read();
  const hide = () => { try { localStorage.setItem(k, '1'); } catch { /* private mode: hide for now */ } setState({ k, hidden: true }); };
  return [hidden, hide];
}

export function useTeam(includeInactive = false) {
  return useLiveQuery(async () => {
    const all = await db.team.toArray();
    return all.filter((m) => includeInactive || m.active).sort((a, b) => a.name.localeCompare(b.name));
  }, [includeInactive]) ?? [];
}
