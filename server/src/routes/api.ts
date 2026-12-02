import { Router } from 'express';
import { setTimeout as sleep } from 'node:timers/promises';
import multer from 'multer';
import { slugCode, uuid } from '@think/shared';
import { audit, getDb } from '../db.ts';
import { calendarUrl } from '../services/calendarFeed.ts';
import { codeMatches, requireAuth, requireRole, scope, teamUser } from '../lib/auth.ts';
import { commitInventory, previewInventory } from '../services/inventory.ts';
import { runReminders } from '../services/reminders.ts';
import { booksFile } from '../services/zohoBooks.ts';
import { addManualContract, billingOverview, createQuarterInvoice, markInvoiceSent, markWccSent, syncInvoiceFiles, quarterBundle, saveQuarterDoc, sendWccMail, syncContracts, wccNumber } from '../services/billing.ts';
import { STAMP_PNG_BASE64 } from '../assets/stamp.ts';
import { collectSignedWccs } from '../services/signedWcc.ts';
import { config } from '../config.ts';
import { quarterFromKey } from '@think/shared';

export const api = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ---------- auth ----------
api.post('/auth/login', async (req, res) => {
  if (!codeMatches(req.body?.code)) {
    await sleep(600); // slows down guessing
    return res.status(401).json({ error: 'That code is not right' });
  }
  const user = teamUser(req.body?.name);
  const db = await getDb();
  await audit(db, { user, action: 'auth.unlock', entityType: 'device', changes: { name: user.name } });
  res.json({ token: String(req.body.code), user });
});

api.use(requireAuth);
api.get('/auth/me', (req, res) => res.json(req.user));

/** Which products have a photo, with a version for caching. */
api.get('/product-photos', async (_req, res) => {
  const db = await getDb();
  const rows = (await db.query<{ key: string; label: string; updated_at: Date }>(`SELECT key, label, updated_at FROM product_photos ORDER BY key`)).rows;
  res.json(rows.map((r) => ({ key: r.key, label: r.label, v: new Date(r.updated_at).getTime() })));
});

// ---------- billing: contracts from Zoho PIs, four quarters each (services/billing.ts) ----------
api.get('/billing', async (_req, res, next) => {
  try { res.json(await billingOverview(await getDb())); } catch (e) { next(e); }
});
api.post('/billing/sync', async (_req, res) => {
  try { res.json(await syncContracts(await getDb())); } catch (e) { res.status(502).json({ error: (e as Error).message }); }
});
const fail = (res: import('express').Response, e: unknown, code = 400) => res.status(code).json({ error: (e as Error).message });
/** The company stamp with the authorised signature, for the WCC (signed-in users only). */
api.get('/billing/stamp', (_req, res) => { res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, max-age=86400'); res.end(Buffer.from(STAMP_PNG_BASE64, 'base64')); });
api.post('/billing/check-signed', async (_req, res) => {
  try { res.json(await collectSignedWccs(await getDb())); } catch (e) { fail(res, e, 502); }
});
/** A site billed on a PO with no PI in Zoho yet: { buildingId, poNumber, basicAmount, startDate }. */
api.post('/billing/manual', async (req, res) => {
  try {
    const { buildingId, poNumber, basicAmount, startDate } = req.body ?? {};
    if (!buildingId || !/^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) throw new Error('Site and start date are needed');
    res.json({ id: await addManualContract(await getDb(), String(buildingId), String(poNumber ?? ''), Number(basicAmount) || 0, String(startDate)) });
  } catch (e) { fail(res, e); }
});
api.get('/billing/mail', (_req, res) => res.json({ enabled: !!config.smtpUrl, from: config.mailFrom }));
api.post('/billing/:cid/:qk/wcc-number', async (req, res) => {
  try {
    const q = quarterFromKey(req.params.qk); if (!q) throw new Error('Unknown quarter');
    res.json({ no: await wccNumber(await getDb(), req.params.cid, req.params.qk, `${q.fy}-${String((q.fy + 1) % 100).padStart(2, '0')}`, req.body?.no) });
  } catch (e) { fail(res, e); }
});
api.post('/billing/:cid/:qk/doc', upload.single('file'), async (req, res) => {
  try {
    const kind = String(req.body?.kind ?? '');
    if (!['site_report', 'wcc', 'wcc_signed'].includes(kind) || !req.file) throw new Error('Choose a file');
    const db = await getDb();
    const id = await saveQuarterDoc(db, req.params.cid, req.params.qk, kind as 'wcc', { name: req.file.originalname, mime: req.file.mimetype, data: req.file.buffer }, req.user!);
    // Once the quarter has its Zoho invoice, a new signed WCC or report goes onto it straight away.
    let zoho: Awaited<ReturnType<typeof syncInvoiceFiles>> | null = null;
    if (kind !== 'wcc') zoho = await syncInvoiceFiles(db, req.params.cid, req.params.qk).catch(() => null);
    res.json({ id, zoho: zoho ? { attached: zoho.attached } : null });
  } catch (e) { fail(res, e); }
});
api.post('/billing/:cid/:qk/sent', async (req, res) => {
  try {
    const to = String(req.body?.to ?? '').trim();
    if (req.body?.email) await sendWccMail(await getDb(), req.params.cid, req.params.qk, to, String(req.body?.cc ?? ''));
    else await markWccSent(await getDb(), req.params.cid, req.params.qk, to);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
api.get('/billing/:cid/:qk/bundle', async (req, res) => {
  try {
    const b = await quarterBundle(await getDb(), req.params.cid, req.params.qk);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${b.name.replace(/[^\w.\- ]+/g, '_')}"`);
    res.setHeader('X-Parts', b.parts.join(','));
    res.end(Buffer.from(b.pdf));
  } catch (e) { fail(res, e); }
});
api.post('/billing/:cid/:qk/invoice-sent', async (req, res) => {
  try {
    const on = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.on)) ? String(req.body.on) : new Date().toISOString().slice(0, 10);
    res.json(await markInvoiceSent(await getDb(), req.params.cid, req.params.qk, on, req.user!.name));
  } catch (e) { fail(res, e, 502); }
});
api.post('/billing/:cid/:qk/zoho-files', async (req, res) => {
  try { res.json(await syncInvoiceFiles(await getDb(), req.params.cid, req.params.qk)); } catch (e) { fail(res, e, 502); }
});
/** Open a file attached to a Zoho invoice. */
api.get('/billing/zoho-file/:inv/:doc', async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.inv) || !/^\d+$/.test(req.params.doc)) throw new Error('Bad file');
    const f = await booksFile(`/invoices/${req.params.inv}/documents/${req.params.doc}`);
    res.setHeader('Content-Type', f.type); res.setHeader('Cache-Control', 'private, max-age=300'); res.end(Buffer.from(f.data));
  } catch (e) { fail(res, e, 502); }
});
api.post('/billing/:cid/:qk/invoice', async (req, res) => {
  try { res.json(await createQuarterInvoice(await getDb(), req.params.cid, req.params.qk, String(req.body?.inspectionDate ?? ''))); } catch (e) { fail(res, e, 502); }
});

/** The calendar feed link (see services/calendarFeed.ts). */
api.get('/calendar-link', (_req, res) => res.json({ url: calendarUrl() }));

// ---------- photos ----------
api.get('/photos/:id', async (req, res) => {
  const db = await getDb();
  const s = scope(req.user!, 'client_id', 1);
  const r = (await db.query<{ data: Uint8Array; mime: string }>(`SELECT data, mime FROM photos WHERE id = $1 AND ${s.sql}`, [req.params.id, ...s.params])).rows[0];
  if (!r) return res.status(404).end();
  res.setHeader('Content-Type', r.mime);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.end(Buffer.from(r.data));
});

// ---------- site documents (purchase orders) ----------
api.get('/documents/:id', async (req, res) => {
  const db = await getDb();
  const s = scope(req.user!, 'client_id', 1);
  const r = (await db.query<{ data: Uint8Array | null; mime: string | null; file_name: string | null }>(
    `SELECT data, mime, file_name FROM documents WHERE id = $1 AND NOT deleted AND ${s.sql}`, [req.params.id, ...s.params])).rows[0];
  if (!r?.data || !r.mime) return res.status(404).end();
  res.setHeader('Content-Type', r.mime);
  res.setHeader('Content-Disposition', `inline; filename="${(r.file_name ?? 'purchase-order').replace(/[^\w.\- ]+/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.end(Buffer.from(r.data));
});

// ---------- inventory import ----------
api.post('/import/preview', requireRole('admin'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Attach the inventory .xlsx file' });
  try {
    const r = await previewInventory(req.file.buffer);
    res.json({ ...r, units: r.units.slice(0, 2000) });
  } catch (e) { res.status(422).json({ error: (e as Error).message }); }
});

api.post('/import/commit', requireRole('admin'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Attach the inventory .xlsx file' });
  const db = await getDb();
  const clientName = String(req.body.clientName ?? '').trim();
  let clientId = String(req.body.clientId ?? '');
  try {
    const result = await previewInventory(req.file.buffer);
    const out = await db.tx(async (q) => {
      let code: string;
      if (!clientId) {
        if (!clientName) throw new Error('Choose a client or enter a new client name');
        clientId = uuid(); code = slugCode(clientName, 4);
        await q.query('INSERT INTO clients (id, name, code) VALUES ($1,$2,$3)', [clientId, clientName, code]);
      } else {
        const c = (await q.query<{ code: string }>('SELECT code FROM clients WHERE id = $1', [clientId])).rows[0];
        if (!c) throw new Error('Client not found');
        code = c.code;
      }
      return commitInventory(q, { clientId, clientCode: code, filename: req.file!.originalname, result, user: req.user! });
    });
    res.json(out);
  } catch (e) { res.status(422).json({ error: (e as Error).message }); }
});

api.get('/import/batches', requireRole('admin'), async (_req, res) => {
  const db = await getDb();
  res.json((await db.query('SELECT id, client_id, filename, created_at, summary FROM import_batches ORDER BY created_at DESC LIMIT 20')).rows);
});

// ---------- audit trail ----------
api.get('/audit', async (req, res) => {
  const db = await getDb();
  const u = req.user!;
  const params: unknown[] = [];
  const where: string[] = [];
  if (u.role === 'client_admin') { params.push(u.clientId); where.push(`client_id = $${params.length}`); }
  if (req.query.entityId) { params.push(String(req.query.entityId)); where.push(`entity_id = $${params.length}`); }
  if (req.query.action) { params.push(`${String(req.query.action)}%`); where.push(`action LIKE $${params.length}`); }
  params.push(Math.min(Number(req.query.limit ?? 200), 1000));
  const r = await db.query(`SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT $${params.length}`, params);
  res.json(r.rows.map((x: any) => ({ ...x, at: x.at instanceof Date ? x.at.toISOString() : x.at })));
});

// ---------- reminders ----------
api.post('/reminders/run', requireRole('admin', 'reviewer'), async (_req, res) => {
  res.json(await runReminders());
});
