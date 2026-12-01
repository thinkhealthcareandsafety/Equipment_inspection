import Dexie, { type EntityTable } from 'dexie';
import type {
  Asset, Building, ChecklistTemplate, Client, Floor, Inspection, Location, PhotoMeta, SiteDocument, TeamMember, Visit,
} from '@think/shared';

/** A site document as kept on this device; the file itself is kept once it was added here or opened. */
export interface LocalDocument extends SiteDocument { blob?: Blob; synced?: boolean }

export interface LocalPhoto extends PhotoMeta {
  blob?: Blob; // present when captured on this device or cached after download
  synced: boolean;
}

export interface OutboxOp {
  seq?: number;
  opId: string;
  type: 'inspection.upsert' | 'photo.put' | 'asset.update' | 'floor.upsert' | 'location.upsert' | 'team.upsert' | 'visit.upsert' | 'building.contacts' | 'document.put' | 'asset.create' | 'building.location' | 'inspection.void' | 'building.closed';
  entityId: string;
  payload: unknown;
  clientAt: string;
  offline: boolean;
  attempts: number;
  state: 'pending' | 'failed';
  lastError?: string;
}

export interface Notice { id: string; clientId: string | null; assetId: string | null; kind: string; title: string; body: string; createdAt: string; read?: boolean }

export interface Meta { key: string; value: unknown }

export const db = new Dexie('think-inspect') as Dexie & {
  clients: EntityTable<Client, 'id'>;
  buildings: EntityTable<Building, 'id'>;
  floors: EntityTable<Floor, 'id'>;
  locations: EntityTable<Location, 'id'>;
  assets: EntityTable<Asset, 'id'>;
  inspections: EntityTable<Inspection, 'id'>;
  photos: EntityTable<LocalPhoto, 'id'>;
  templates: EntityTable<ChecklistTemplate & { active?: boolean }, 'id'>;
  team: EntityTable<TeamMember, 'id'>;
  notifications: EntityTable<Notice, 'id'>;
  visits: EntityTable<Visit, 'id'>;
  documents: EntityTable<LocalDocument, 'id'>;
  outbox: EntityTable<OutboxOp, 'seq'>;
  meta: EntityTable<Meta, 'key'>;
};

db.version(1).stores({
  clients: 'id',
  buildings: 'id, clientId, city',
  floors: 'id, buildingId',
  locations: 'id, floorId, buildingId',
  assets: 'id, buildingId, floorId, clientId, status, nextDueDate, equipmentType',
  inspections: 'id, assetId, buildingId, clientId, status, updatedAt',
  photos: 'id, inspectionId',
  templates: 'id',
  team: 'id',
  notifications: 'id, createdAt',
  outbox: '++seq, opId, entityId, type, state',
  meta: 'key',
});
// v2: planned site visits (the quarter's schedule). Existing tables and data are kept as they are.
db.version(2).stores({ visits: 'id, buildingId, date' });
// v3: site documents (purchase orders).
db.version(3).stores({ documents: 'id, buildingId' });

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  return ((await db.meta.get(key))?.value as T) ?? fallback;
}
export const setMeta = (key: string, value: unknown) => db.meta.put({ key, value });

export async function wipeLocal() {
  await db.transaction('rw', db.tables, async () => { for (const t of db.tables) await t.clear(); });
}
