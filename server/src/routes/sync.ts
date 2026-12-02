import { Router } from 'express';
import { z } from 'zod';
import { DOCUMENT_MAX_BYTES, DOCUMENT_TYPES, isISODate, isMapsHost, isProductKey, isShortMapsLink, parseMapsCoords, parseMapsPlace, uuid, type Inspection, type SiteContact, type SiteGeo } from '@think/shared';
import { audit, getDb, type Queryable } from '../db.ts';
import { codeMatches, isStaff, requireAuth, scope, type AuthUser } from '../lib/auth.ts';
import { toAsset, toBuilding, toClient, toDocument, toFloor, toInspection, toLocation, toTeam, toVisit } from '../lib/mappers.ts';
import { OpError, upsertInspection, voidInspection } from '../services/inspections.ts';
import { sendVisitMail, type VisitChange } from '../services/visitMail.ts';

export const sync = Router();
sync.use(requireAuth);

/**
 * Incremental pull, in pages. Every table shares one change sequence, so a page is "the next PAGE changes
 * in order". This keeps each response far below the host's 4.5 MB limit however many inspections exist.
 */
const PAGE = 60;
sync.get('/pull', async (req, res) => {
  const db = await getDb();
  const u = req.user!;
  const since = Math.max(0, Number(req.query.since ?? 0) || 0);
  const head = Number((await db.query<{ v: string }>('SELECT last_value AS v FROM change_seq')).rows[0].v);
  const cid = u.role === 'client_admin' ? u.clientId : null;
  const own = (col: string) => (cid ? `AND ${col} = $3` : '');
  const ownParams = cid ? [cid] : [];

  // Where does this page end? The PAGE+1'th change tells us whether more remain.
  const seqs = (await db.query<{ seq: string }>(
    `SELECT seq FROM (
       SELECT seq FROM clients WHERE seq > $1 ${own('id')}
       UNION ALL SELECT seq FROM buildings WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM floors WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM locations WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM assets WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM inspections WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM photos WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM visits WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM documents WHERE seq > $1 ${own('client_id')}
       UNION ALL SELECT seq FROM templates WHERE seq > $1
       UNION ALL SELECT seq FROM team_members WHERE seq > $1
       UNION ALL SELECT seq FROM notifications WHERE seq > $1 ${cid ? 'AND (client_id IS NULL OR client_id = $3)' : ''}
     ) c ORDER BY seq LIMIT $2`, [since, PAGE + 1, ...ownParams])).rows.map((r) => Number(r.seq));
  const hasMore = seqs.length > PAGE;
  const upTo = hasMore ? seqs[PAGE - 1] : head;

  const s = scope(u, 'client_id', 2);
  const sel = (table: string, scoped = true) =>
    db.query(`SELECT * FROM ${table} WHERE seq > $1 AND seq <= $2 ${scoped ? `AND ${s.sql}` : ''} ORDER BY seq`, [since, upTo, ...(scoped ? s.params : [])]);
  const cs = u.role === 'client_admin' ? { sql: 'id = $3', params: [u.clientId] } : { sql: 'true', params: [] };
  const [clients, buildings, floors, locations, assets, inspections, photos, templates, team, notifications, visits, documents] = await Promise.all([
    db.query(`SELECT * FROM clients WHERE seq > $1 AND seq <= $2 AND ${cs.sql}`, [since, upTo, ...cs.params]),
    sel('buildings'), sel('floors'), sel('locations'), sel('assets'), sel('inspections'),
    db.query(`SELECT id, inspection_id, client_id, check_no, mime, caption, created_by, created_at, seq FROM photos
              WHERE seq > $1 AND seq <= $2 AND ${s.sql}`, [since, upTo, ...s.params]),
    sel('templates', false),
    isStaff(u) ? sel('team_members', false) : Promise.resolve({ rows: [] }),
    db.query(`SELECT * FROM notifications WHERE seq > $1 AND seq <= $2 AND (client_id IS NULL OR ${s.sql}) ORDER BY seq`, [since, upTo, ...s.params]),
    sel('visits'),
    db.query(`SELECT id, client_id, building_id, kind, number, doc_date, note, file_name, mime, size, created_by, created_by_name, created_at, deleted, seq
              FROM documents WHERE seq > $1 AND seq <= $2 AND kind = 'purchase_order' AND ${s.sql} ORDER BY seq`, [since, upTo, ...s.params]),
  ]);
  res.json({
    cursor: upTo,
    hasMore,
    full: since === 0,
    clients: clients.rows.map(toClient),
    buildings: buildings.rows.map(toBuilding),
    floors: floors.rows.map(toFloor),
    locations: locations.rows.map(toLocation),
    assets: assets.rows.map(toAsset),
    inspections: inspections.rows.map(toInspection),
    photos: photos.rows.map((r: any) => ({ id: r.id, inspectionId: r.inspection_id, checkNo: r.check_no, mime: r.mime, caption: r.caption,
      createdBy: r.created_by, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at })),
    templates: templates.rows.map((r: any) => ({ ...r.definition, active: r.active })),
    team: team.rows.map(toTeam),
    visits: visits.rows.map(toVisit),
    documents: documents.rows.map(toDocument),
    notifications: notifications.rows.map((r: any) => ({ id: r.id, clientId: r.client_id, assetId: r.asset_id, kind: r.kind, title: r.title,
      body: r.body, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at })),
  });
});

const Op = z.object({
  opId: z.string().min(8),
  type: z.enum(['inspection.upsert', 'photo.put', 'asset.update', 'floor.upsert', 'location.upsert', 'team.upsert', 'visit.upsert', 'building.contacts', 'document.put', 'asset.create', 'building.location', 'inspection.void', 'product.photo', 'building.closed']),
  clientAt: z.string().optional(),
  offline: z.boolean().optional(),
  payload: z.any(),
});
const Push = z.object({ deviceId: z.string().optional(), ops: z.array(Op).max(200) });

/** Applies queued offline operations in order. Each op is idempotent on opId. */
sync.post('/push', async (req, res) => {
  const parsed = Push.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Malformed sync request' });
  const u = req.user!;
  if (!isStaff(u)) return res.status(403).json({ error: 'Read-only access' });
  const db = await getDb();
  const results = [];
  const afterCommit: (() => Promise<unknown>)[] = [];
  for (const op of parsed.data.ops) {
    const meta = { deviceId: parsed.data.deviceId ?? null, clientAt: op.clientAt ?? null, offline: op.offline ?? false };
    const post: (() => Promise<unknown>)[] = [];
    try {
      const out = await db.tx(async (q) => {
        const done = await q.query<{ result: unknown }>('SELECT result FROM sync_ops WHERE op_id = $1', [op.opId]);
        if (done.rows.length) return done.rows[0].result; // already applied: nothing is sent twice
        const r = await apply(q, u, op.type, op.payload, meta, post);
        await q.query('INSERT INTO sync_ops (op_id, user_id, result) VALUES ($1,$2,$3)', [op.opId, u.id, JSON.stringify(r)]);
        return r;
      });
      afterCommit.push(...post);
      results.push({ opId: op.opId, ok: true, result: out });
    } catch (e) {
      const err = e as OpError;
      results.push({ opId: op.opId, ok: false, code: err.code ?? 'error', error: err.message, current: err.current ?? null });
      if (!(e instanceof OpError)) console.error('[sync]', op.type, e);
    }
  }
  // Emails go out after the change is saved; a slow or failing mail server never blocks or fails the sync.
  if (afterCommit.length) await Promise.race([Promise.allSettled(afterCommit.map((f) => f())), new Promise((r) => setTimeout(r, 9000))]);
  res.json({ results });
});

type Meta = { deviceId: string | null; clientAt: string | null; offline: boolean };

async function apply(q: Queryable, u: AuthUser, type: string, p: any, meta: Meta, post: (() => Promise<unknown>)[] = []): Promise<unknown> {
  switch (type) {
    case 'inspection.upsert':
      return upsertInspection(q, u, p.inspection as Inspection, p.baseRev ?? null, meta);

    case 'inspection.void': {
      // A signed inspection is a certificate: cancelling one needs the PIN again, typed at that moment.
      if (u.role === 'client_admin') throw new OpError('forbidden', 'Only Think Health staff can cancel an inspection');
      if (!codeMatches(p.pin)) throw new OpError('forbidden', 'That PIN is not right');
      const reason = clip(p.reason, 200);
      if (reason.length < 3) throw new OpError('invalid', 'Say why the inspection is cancelled');
      return voidInspection(q, u, String(p.id), reason, meta);
    }

    case 'photo.put': {
      const insp = (await q.query<{ client_id: string; status: string }>('SELECT client_id, status FROM inspections WHERE id = $1', [p.inspectionId])).rows[0];
      if (!insp) throw new OpError('invalid', 'Photo belongs to an inspection that has not synced yet');
      const data = Buffer.from(String(p.data), 'base64');
      if (data.length > 8 * 1024 * 1024) throw new OpError('invalid', 'Photo too large');
      await q.query(`INSERT INTO photos (id, inspection_id, client_id, check_no, mime, caption, data, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
        [p.id, p.inspectionId, insp.client_id, p.checkNo ?? null, p.mime ?? 'image/jpeg', p.caption ?? '', data, u.id]);
      await audit(q, { user: u, action: 'photo.add', entityType: 'inspection', entityId: p.inspectionId, clientId: insp.client_id,
        changes: { photoId: p.id, checkNo: p.checkNo }, ...meta });
      return { id: p.id };
    }

    case 'asset.update': {
      const row = (await q.query('SELECT * FROM assets WHERE id = $1 FOR UPDATE', [p.id])).rows[0];
      if (!row) throw new OpError('not_found', 'Asset not found');
      const before = toAsset(row);
      const allowed = ['floorId', 'locationId', 'serialNumber', 'manufacturer', 'model', 'installDate', 'assetTag', 'status'] as const;
      const cols: Record<string, string> = { floorId: 'floor_id', locationId: 'location_id', serialNumber: 'serial_number',
        manufacturer: 'manufacturer', model: 'model', installDate: 'install_date', assetTag: 'asset_tag', status: 'status' };
      // "Not on site" (2 Dec 2026): a unit can only be taken off the site or put back, nothing else, from here.
      if ('status' in (p.patch ?? {}) && !['not_on_site', 'in_service'].includes(p.patch.status)) throw new OpError('invalid', 'Unit status can only be set to not on site or in service');
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const sets: string[] = []; const params: unknown[] = [p.id];
      for (const k of allowed) {
        if (!(k in (p.patch ?? {}))) continue;
        const v = p.patch[k] === '' ? null : p.patch[k];
        if ((before as any)[k] === v) continue;
        changes[k] = { from: (before as any)[k], to: v };
        params.push(v); sets.push(`${cols[k]} = $${params.length}`);
      }
      // Clear data-quality flags that the field update resolves.
      const flags = new Set(before.dataFlags);
      const after = { ...before, ...Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.to])) };
      if (after.floorId) flags.delete('FLOOR_UNASSIGNED'); else flags.add('FLOOR_UNASSIGNED');
      if (after.serialNumber) flags.delete('SERIAL_MISSING');
      if (after.manufacturer) { flags.delete('MAKE_UNKNOWN'); flags.delete('MAKE_AMBIGUOUS'); }
      if (after.model) flags.delete('MODEL_UNKNOWN');
      if ('installDate' in changes && after.installDate) { flags.delete('AGE_UNKNOWN'); flags.delete('AGE_ESTIMATED'); flags.delete('AGE_AMBIGUOUS'); params.push(false); sets.push(`install_date_estimated = $${params.length}`); }
      params.push(JSON.stringify([...flags])); sets.push(`data_flags = $${params.length}`);
      if (!Object.keys(changes).length) return toAsset(row);
      await q.query(`UPDATE assets SET ${sets.join(', ')}, updated_at = now(), seq = nextval('change_seq') WHERE id = $1`, params);
      await audit(q, { user: u, action: 'asset.update', entityType: 'asset', entityId: p.id, clientId: before.clientId, changes, ...meta });
      return toAsset((await q.query('SELECT * FROM assets WHERE id = $1', [p.id])).rows[0]);
    }

    case 'floor.upsert': {
      const b = (await q.query<{ client_id: string }>('SELECT client_id FROM buildings WHERE id = $1', [p.buildingId])).rows[0];
      if (!b) throw new OpError('not_found', 'Building not found');
      await q.query(`INSERT INTO floors (id, building_id, client_id, name, sort_order, deleted, block) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (id) DO UPDATE SET name = $4, sort_order = $5, deleted = $6, block = $7, seq = nextval('change_seq')`,
        [p.id, p.buildingId, b.client_id, String(p.name).trim(), p.sortOrder ?? 0, !!p.deleted, clip(p.block, 40) || null]);
      await audit(q, { user: u, action: p.deleted ? 'floor.delete' : 'floor.upsert', entityType: 'floor', entityId: p.id, clientId: b.client_id, changes: { name: p.name, block: p.block ?? null }, ...meta });
      return { id: p.id };
    }

    case 'location.upsert': {
      const f = (await q.query<{ building_id: string; client_id: string }>('SELECT building_id, client_id FROM floors WHERE id = $1', [p.floorId])).rows[0];
      if (!f) throw new OpError('not_found', 'Floor not found');
      await q.query(`INSERT INTO locations (id, floor_id, building_id, client_id, name, deleted) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (id) DO UPDATE SET name = $5, deleted = $6, seq = nextval('change_seq')`,
        [p.id, p.floorId, f.building_id, f.client_id, String(p.name).trim(), !!p.deleted]);
      await audit(q, { user: u, action: p.deleted ? 'location.delete' : 'location.upsert', entityType: 'location', entityId: p.id, clientId: f.client_id, changes: { name: p.name }, ...meta });
      return { id: p.id };
    }

    case 'team.upsert': {
      const name = String(p.name ?? '').trim();
      if (!name) throw new OpError('invalid', 'Name is required');
      const prev = (await q.query('SELECT * FROM team_members WHERE id = $1', [p.id])).rows[0];
      // Deleting is a soft delete: past inspections keep the person's name and signature.
      await q.query(`INSERT INTO team_members (id, name, designation, phone, email, active) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (id) DO UPDATE SET name=$2, designation=$3, phone=$4, email=$5, active=$6, seq=nextval('change_seq')`,
        [p.id, name, p.designation || 'Inspector', p.phone || null, p.email || null, p.active !== false]);
      await audit(q, { user: u, action: !prev ? 'team.add' : p.active === false ? 'team.remove' : 'team.update', entityType: 'team_member',
        entityId: p.id, changes: { name, designation: p.designation, before: prev ? toTeam(prev) : null }, ...meta });
      return { id: p.id };
    }

    case 'visit.upsert': {
      const b = (await q.query<{ client_id: string }>('SELECT client_id FROM buildings WHERE id = $1', [p.buildingId])).rows[0];
      if (!b) throw new OpError('not_found', 'Site not found');
      if (!isISODate(p.date)) throw new OpError('invalid', 'Pick a date for the visit');
      const status = p.status === 'cancelled' ? 'cancelled' : 'planned';
      const time = typeof p.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time) ? p.time : '';
      const prev = (await q.query<Record<string, any>>(`SELECT * FROM visits WHERE id = $1`, [p.id])).rows[0];
      await q.query(`INSERT INTO visits (id, client_id, building_id, visit_date, inspector, note, status, created_by, created_by_name, visit_time)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO UPDATE SET visit_date=$4, inspector=$5, note=$6, status=$7, visit_time=$10, updated_at=now(), seq=nextval('change_seq')`,
        [p.id, b.client_id, p.buildingId, p.date, clip(p.inspector, 300), clip(p.note, 500), status, u.id, clip(p.createdByName || u.name, 80), time]);
      await audit(q, { user: u, action: !prev ? 'visit.plan' : status === 'cancelled' ? 'visit.cancel' : 'visit.update', entityType: 'visit',
        entityId: p.id, clientId: b.client_id, changes: { site: p.buildingId, date: p.date, inspector: p.inspector, before: prev ? toVisit(prev) : null }, ...meta });
      const saved = toVisit((await q.query('SELECT * FROM visits WHERE id = $1', [p.id])).rows[0]);
      const before = prev ? toVisit(prev) : null;
      const change: VisitChange | null = !before ? (status === 'planned' ? 'planned' : null)
        : status === 'cancelled' ? (before.status === 'planned' ? 'cancelled' : null)
        : before.status === 'cancelled' ? 'planned'
        : before.date !== saved.date || (before.time ?? '') !== (saved.time ?? '') || before.inspector !== saved.inspector ? 'changed' : null;
      if (change) {
        post.push(async () => {
          const db = await getDb();
          try {
            const r = await sendVisitMail(db, saved, change, before, u.name);
            await audit(db, { user: u, action: r.sent ? 'visit.email' : 'visit.email_skipped', entityType: 'visit', entityId: saved.id, clientId: saved.clientId, changes: { change, ...r } });
          } catch (e) {
            console.error('[mail] visit', saved.id, e);
            await audit(db, { user: u, action: 'visit.email_failed', entityType: 'visit', entityId: saved.id, clientId: saved.clientId, changes: { change, error: String((e as Error).message ?? e) } }).catch(() => undefined);
          }
        });
      }
      return saved;
    }

    case 'asset.create': {
      // A unit the inventory sheet missed (found on site). Admins only; the tag must be new for this client.
      if (u.role !== 'admin') throw new OpError('forbidden', 'Only an administrator can add a unit');
      const b = (await q.query<{ client_id: string }>('SELECT client_id FROM buildings WHERE id = $1', [p.buildingId])).rows[0];
      if (!b) throw new OpError('not_found', 'Site not found');
      if (!['wheelchair', 'scoop_stretcher', 'folding_stretcher'].includes(p.equipmentType)) throw new OpError('invalid', 'Unknown equipment type');
      const tag = clip(p.assetTag, 40).toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]{2,}$/.test(tag)) throw new OpError('invalid', 'Check the asset ID');
      const dup = (await q.query('SELECT id FROM assets WHERE client_id = $1 AND asset_tag = $2', [b.client_id, tag])).rows[0];
      if (dup) throw new OpError('conflict', `${tag} already exists`);
      const serial = clip(p.serialNumber, 80) || null;
      const flags = [...(serial ? [] : ['SERIAL_MISSING']), ...(p.manufacturer ? [] : ['MAKE_UNKNOWN']), ...(p.model ? [] : ['MODEL_UNKNOWN']), 'AGE_UNKNOWN', ...(p.floorId ? [] : ['FLOOR_UNASSIGNED'])];
      await q.query(`INSERT INTO assets (id, client_id, building_id, floor_id, location_id, equipment_type, asset_tag, manufacturer, model, serial_number, data_flags)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [p.id, b.client_id, p.buildingId, p.floorId || null, p.locationId || null, p.equipmentType, tag, clip(p.manufacturer, 120) || null, clip(p.model, 120) || null, serial, JSON.stringify(flags)]);
      await audit(q, { user: u, action: 'asset.create', entityType: 'asset', entityId: p.id, clientId: b.client_id, changes: { tag, site: p.buildingId, type: p.equipmentType, note: clip(p.note, 300) }, ...meta });
      return toAsset((await q.query('SELECT * FROM assets WHERE id = $1', [p.id])).rows[0]);
    }

    case 'product.photo': {
      // One photo per product (make / model), shown on every unit of it. Staff only.
      if (u.role === 'client_admin') throw new OpError('forbidden', 'Only Think Health staff can change product photos');
      const key = String(p.key ?? '');
      if (!isProductKey(key)) throw new OpError('invalid', 'Unknown product');
      const mime = String(p.mime ?? 'image/jpeg');
      if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new OpError('invalid', 'Use a JPEG, PNG or WebP photo');
      const data = Buffer.from(String(p.data ?? ''), 'base64');
      if (!data.length || data.length > 3 * 1024 * 1024) throw new OpError('invalid', 'Photo too large');
      await q.query(`INSERT INTO product_photos (key, label, mime, data, updated_by, updated_by_name) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (key) DO UPDATE SET label=$2, mime=$3, data=$4, updated_by=$5, updated_by_name=$6, updated_at=now()`,
        [key, clip(p.label, 80), mime, data, u.id, clip(u.name, 80)]);
      await audit(q, { user: u, action: 'product.photo', entityType: 'product', entityId: key, changes: { label: p.label, bytes: data.length }, ...meta });
      return { key };
    }

    case 'document.put': {
      const b = (await q.query<{ client_id: string }>('SELECT client_id FROM buildings WHERE id = $1', [p.buildingId])).rows[0];
      if (!b) throw new OpError('not_found', 'Site not found');
      const number = clip(p.number, 60);
      if (!number && !p.deleted) throw new OpError('invalid', 'Enter the purchase order number');
      if (p.date && !isISODate(p.date)) throw new OpError('invalid', 'Check the purchase order date');
      let data: Buffer | null = null;
      if (p.data) {
        if (!DOCUMENT_TYPES.includes(p.mime)) throw new OpError('invalid', 'Attach a photo (JPG or PNG) or a PDF');
        data = Buffer.from(String(p.data), 'base64');
        if (data.length > DOCUMENT_MAX_BYTES) throw new OpError('invalid', 'That file is too large (3 MB at most)');
      }
      const prev = (await q.query<Record<string, any>>('SELECT id, number, deleted FROM documents WHERE id = $1', [p.id])).rows[0];
      if (!prev) {
        await q.query(`INSERT INTO documents (id, client_id, building_id, kind, number, doc_date, note, file_name, mime, size, data, created_by, created_by_name, deleted)
          VALUES ($1,$2,$3,'purchase_order',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [p.id, b.client_id, p.buildingId, number, p.date || null, clip(p.note, 500), data ? clip(p.fileName, 120) || null : null, data ? p.mime : null,
            data ? data.length : null, data, u.id, clip(p.createdByName || u.name, 80), !!p.deleted]);
      } else if (data) {
        await q.query(`UPDATE documents SET number=$2, doc_date=$3, note=$4, file_name=$5, mime=$6, size=$7, data=$8, deleted=$9, seq=nextval('change_seq') WHERE id=$1`,
          [p.id, number || prev.number, p.date || null, clip(p.note, 500), clip(p.fileName, 120) || null, p.mime, data.length, data, !!p.deleted]);
      } else {
        await q.query(`UPDATE documents SET number=$2, doc_date=$3, note=$4, deleted=$5, seq=nextval('change_seq') WHERE id=$1`,
          [p.id, number || prev.number, p.date || null, clip(p.note, 500), !!p.deleted]);
      }
      await audit(q, { user: u, action: p.deleted ? 'po.delete' : prev ? 'po.update' : 'po.add', entityType: 'document', entityId: p.id, clientId: b.client_id,
        changes: { site: p.buildingId, number, date: p.date || null, file: data ? { mime: p.mime, size: data.length } : null }, ...meta });
      return toDocument((await q.query(`SELECT id, client_id, building_id, kind, number, doc_date, note, file_name, mime, size, created_by, created_by_name, created_at, deleted, seq
        FROM documents WHERE id = $1`, [p.id])).rows[0]);
    }

    case 'building.location': {
      if (u.role === 'client_admin') throw new OpError('forbidden', 'Only Think Health staff can change a site location');
      const exists = (await q.query<{ client_id: string }>('SELECT client_id FROM buildings WHERE id = $1', [p.id])).rows[0];
      if (!exists) throw new OpError('not_found', 'Site not found');
      let mapsUrl = clip(p.mapsUrl, 600) || null;
      if (mapsUrl && !/^https?:\/\//i.test(mapsUrl) && !parseMapsCoords(mapsUrl)) throw new OpError('invalid', 'Paste the link from Google Maps (Share, then Copy link)');
      if (mapsUrl && /^https?:/i.test(mapsUrl)) {
        let host = ''; try { host = new URL(mapsUrl).hostname; } catch { /* checked below */ }
        if (!isMapsHost(host)) throw new OpError('invalid', 'That is not a Google Maps link');
      }
      // A short link (maps.app.goo.gl/…) hides the pin; follow it to the full link, Google hosts only.
      const full = mapsUrl && isShortMapsLink(mapsUrl) ? await expandMapsLink(mapsUrl) : mapsUrl;
      const pin = parseMapsCoords(full) ?? (Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: Number(p.lat), lng: Number(p.lng) } : null);
      const query = clip(p.query, 300) || parseMapsPlace(full) || clip(p.address, 300);
      const geo: SiteGeo | null = mapsUrl || query || pin
        ? { lat: pin?.lat ?? null, lng: pin?.lng ?? null, query, mapsUrl, exact: !!(pin && (mapsUrl ? parseMapsCoords(full) : p.exact)) }
        : null;
      const row = (await q.query<Record<string, any>>('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [p.id])).rows[0];
      await q.query(`UPDATE buildings SET geo = $2, address = $3, placement = $4, seq = nextval('change_seq') WHERE id = $1`,
        [p.id, geo ? JSON.stringify(geo) : null, clip(p.address, 300) || null, clip(p.placement, 600) || null]);
      await audit(q, { user: u, action: 'site.location', entityType: 'building', entityId: p.id, clientId: row.client_id,
        changes: { before: { geo: row.geo, address: row.address, placement: row.placement }, after: { geo, address: p.address ?? null, placement: p.placement ?? null } }, ...meta });
      return toBuilding((await q.query('SELECT * FROM buildings WHERE id = $1', [p.id])).rows[0]);
    }

    case 'building.closed': {
      const row = (await q.query<Record<string, any>>('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [p.id])).rows[0];
      if (!row) throw new OpError('not_found', 'Site not found');
      await q.query(`UPDATE buildings SET closed = $2, seq = nextval('change_seq') WHERE id = $1`, [p.id, !!p.closed]);
      await audit(q, { user: u, action: p.closed ? 'site.closed' : 'site.reopened', entityType: 'building', entityId: p.id, clientId: row.client_id,
        changes: { closed: !!p.closed }, ...meta });
      return toBuilding((await q.query('SELECT * FROM buildings WHERE id = $1', [p.id])).rows[0]);
    }

    case 'building.contacts': {
      const row = (await q.query<Record<string, any>>('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [p.id])).rows[0];
      if (!row) throw new OpError('not_found', 'Site not found');
      if (!Array.isArray(p.contacts) || p.contacts.length > 20) throw new OpError('invalid', 'Contacts must be a list of up to 20 people');
      const contacts: SiteContact[] = p.contacts.map((c: any) => ({
        id: typeof c?.id === 'string' && c.id ? c.id : uuid(), name: clip(c?.name, 80), phone: clip(c?.phone, 30), role: clip(c?.role, 60),
        ...(c?.email ? { email: clip(c.email, 120) } : {}),
      }));
      if (contacts.some((c) => !c.name)) throw new OpError('invalid', 'Every contact needs a name');
      await q.query(`UPDATE buildings SET contacts = $2, seq = nextval('change_seq') WHERE id = $1`, [p.id, JSON.stringify(contacts)]);
      await audit(q, { user: u, action: 'site.contacts', entityType: 'building', entityId: p.id, clientId: row.client_id,
        changes: { before: row.contacts ?? [], after: contacts }, ...meta });
      return toBuilding((await q.query('SELECT * FROM buildings WHERE id = $1', [p.id])).rows[0]);
    }
  }
  throw new OpError('invalid', `Unknown operation ${type}`);
}

const clip = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** Follows a Google Maps short link (up to 5 hops, Google hosts only) and returns the long link, or the input on any failure. */
async function expandMapsLink(url: string): Promise<string> {
  let cur = url;
  try {
    for (let i = 0; i < 5; i++) {
      const r = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'Mozilla/5.0 (Think Inspect)' } });
      const next = r.headers.get('location');
      if (!next) break;
      const abs = new URL(next, cur);
      if (!isMapsHost(abs.hostname)) break;
      cur = abs.toString();
      if (parseMapsCoords(cur)) break;
    }
  } catch { /* offline or slow: keep what we have */ }
  return cur;
}
