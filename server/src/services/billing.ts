/**
 * Billing pipeline (Sumit, 1 Dec 2026): contracts come from Zoho Books PIs (sales orders) for the inspection item, each
 * split into four quarterly instalments; each quarter's stage comes from the app's own inspections and visits plus the
 * Zoho invoices raised against that PI. Read-only towards Zoho in this step.
 */
import {
  defaultEndDate, invoiceFileKinds, matchSite, parsePiLine, poKey, quarterOf, quarterLabel, quarterState, splitIntoQuarters, STAGE_LABELS, todayISO, type SiteRef,
} from '@think/shared';
import type { Queryable } from '../db.ts';
import { attachToInvoice, books, booksPdf, booksPost, pages, zohoConfigured } from './zohoBooks.ts';

/** The Zoho item(s) billed for equipment inspections ("Annual Inspection JLL"). More can be added in env, comma-separated. */
const ITEM_IDS = (process.env.ZOHO_INSPECTION_ITEM_IDS ?? '982417000019052645').split(',').map((s) => s.trim()).filter(Boolean);

interface ZohoSo { salesorder_id: string; salesorder_number: string; date: string; status: string; customer_id: string; customer_name: string; total: number }
interface ZohoInvoice {
  invoice_id: string; invoice_number: string; date: string; due_date?: string; status: string; total: number; balance: number; reference_number: string;
  cf_purchase_order_number?: string; is_emailed?: boolean;
  einvoice_details?: { status?: string; formatted_status?: string; ack_number?: string; ack_date?: string; inv_ref_num?: string };
}
/** The e-invoice (IRN) as Zoho reports it: pushed to the GST portal with an acknowledgement, or not yet. */
export interface EInvoice { status: string; label: string; ack: string; ackDate: string; irn: string }
/** A file attached to the invoice in Zoho Books. */
export interface ZohoFile { id: string; name: string }
interface StoredInvoice { id: string; number: string; date: string; dueDate?: string; status: string; total: number; balance: number; emailed: boolean; einvoice?: EInvoice | null; files?: ZohoFile[] }
const filesOf = (docs: unknown): ZohoFile[] => (Array.isArray(docs) ? docs : []).map((d: any) => ({ id: String(d.document_id), name: String(d.file_name ?? '') }));
/** The files on one Zoho invoice. */
async function invoiceFiles(id: string): Promise<ZohoFile[]> {
  return filesOf((await books<{ invoice: { documents?: unknown } }>(`/invoices/${id}`)).invoice.documents);
}
const einvoiceOf = (i: ZohoInvoice): EInvoice | null => {
  const e = i.einvoice_details;
  if (!e?.status) return null;
  return { status: e.status, label: e.formatted_status ?? e.status, ack: e.ack_number ?? '', ackDate: (e.ack_date ?? '').slice(0, 10), irn: e.inv_ref_num ?? '' };
};

export async function syncContracts(db: Queryable): Promise<{ contracts: number; matched: number; unmatched: string[] }> {
  if (!zohoConfigured()) throw new Error('Zoho Books is not connected (ZOHO_* settings missing)');
  const sites = (await db.query<SiteRef>(`SELECT id, name, city FROM buildings`)).rows;
  const poDocs = (await db.query<{ building_id: string; number: string }>(`SELECT building_id, number FROM documents WHERE kind = 'purchase_order' AND NOT deleted`)).rows;
  const sos = new Map<string, ZohoSo>();
  const invoices: ZohoInvoice[] = [];
  for (const item of ITEM_IDS) {
    for (const s of await pages<ZohoSo>('/salesorders', 'salesorders', { item_id: item })) sos.set(s.salesorder_id, s);
    invoices.push(...await pages<ZohoInvoice>('/invoices', 'invoices', { item_id: item }));
  }
  const live = invoices.filter((i) => i.status !== 'void');
  const unmatched: string[] = [];
  let matched = 0;
  for (const s of sos.values()) {
    const d = (await books<{ salesorder: Record<string, any> }>(`/salesorders/${s.salesorder_id}`)).salesorder;
    const line = (d.line_items as any[]).find((l) => ITEM_IDS.includes(l.item_id)) ?? d.line_items[0];
    const info = parsePiLine(line?.description ?? '');
    const cf = d.custom_field_hash ?? {};
    const po = String(cf.cf_purchase_order_number_unformatted ?? '');
    const invs = live.filter((i) => i.reference_number === s.salesorder_number);
    // Site: by PO number (the app's PO documents, then the invoices' PO), else by the PI line's "Location Name".
    const keys = [poKey(po), ...invs.map((i) => poKey(i.cf_purchase_order_number))].filter((k) => k.length >= 6);
    const byPo = poDocs.find((p) => keys.includes(poKey(p.number)));
    const byName = matchSite(info, sites);
    const site = byPo ? sites.find((x) => x.id === byPo.building_id) ?? null : byName;
    if (site) matched++; else unmatched.push(`${s.salesorder_number} ${info.locationName || po || '?'}`);
    // Zoho PIs are often copied from another site: say so when the PO's site and the PI's "Location Name" disagree.
    const warning = byPo && site && byName?.id !== site.id
      ? `Zoho PI says "${info.locationName}${info.city ? ', ' + info.city : ''}" but its PO is for ${site.name}, ${site.city}` : '';
    const start = String(cf.cf_purchase_order_date_unformatted || d.date);
    const stored: StoredInvoice[] = [];
    for (const i of invs) {
      // The files accountants attached in Books (PO, signed WCC, report…), so the app shows what JLL will get.
      const files = (i as { has_attachment?: boolean }).has_attachment ? await invoiceFiles(i.invoice_id).catch(() => []) : [];
      stored.push({ id: i.invoice_id, number: i.invoice_number, date: i.date, dueDate: i.due_date, status: i.status, total: i.total, balance: i.balance, emailed: !!i.is_emailed, einvoice: einvoiceOf(i), files });
    }
    await db.query(
      `INSERT INTO contracts (id, number, customer_id, customer_name, building_id, location_name, city, tier, total_equipments, po_number, po_date, pi_date,
         start_date, end_date, basic_amount, total_amount, quantity, zoho_status, invoices, match_source, warning, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20,$21, now())
       ON CONFLICT (id) DO UPDATE SET number = EXCLUDED.number, customer_id = EXCLUDED.customer_id, customer_name = EXCLUDED.customer_name,
         building_id = COALESCE(contracts.building_override, EXCLUDED.building_id), location_name = EXCLUDED.location_name, city = EXCLUDED.city,
         tier = EXCLUDED.tier, total_equipments = EXCLUDED.total_equipments, po_number = EXCLUDED.po_number, po_date = EXCLUDED.po_date,
         pi_date = EXCLUDED.pi_date, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date, basic_amount = EXCLUDED.basic_amount,
         total_amount = EXCLUDED.total_amount, quantity = EXCLUDED.quantity, zoho_status = EXCLUDED.zoho_status, invoices = EXCLUDED.invoices, match_source = EXCLUDED.match_source, warning = EXCLUDED.warning, synced_at = now()`,
      [s.salesorder_id, s.salesorder_number, s.customer_id, s.customer_name, site?.id ?? null, info.locationName, info.city, info.tier, info.totalEquipments,
        po, cf.cf_purchase_order_date_unformatted || null, d.date, start, defaultEndDate(start), Number(d.sub_total ?? 0), Number(d.total ?? 0),
        Number(line?.quantity ?? 1), String(d.status ?? ''), JSON.stringify(stored), byPo ? 'po' : site ? 'name' : '', warning],
    );
  }
  await foldManualContracts(db);
  await db.query(`INSERT INTO app_flags (key, value, at) VALUES ('billing_synced', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now()`,
    [JSON.stringify({ contracts: sos.size, matched, unmatched })]);
  return { contracts: sos.size, matched, unmatched };
}

/**
 * A site billed on a PO that has no PI in Zoho yet (Windsor, Dec 2026) is kept as a "manual" contract so its quarters,
 * WCCs and signed copies have a home. Once accounts raise the PI and the sync matches it to the same site, everything
 * kept on the manual contract moves to the real one and the manual one goes.
 */
export async function addManualContract(db: Queryable, buildingId: string, poNumber: string, basicAmount: number, startDate: string) {
  const b = (await db.query<{ name: string; city: string }>(`SELECT name, city FROM buildings WHERE id = $1`, [buildingId])).rows[0];
  if (!b) throw new Error('Site not found');
  const id = `manual-${buildingId}`;
  await db.query(
    `INSERT INTO contracts (id, number, customer_name, building_id, location_name, city, po_number, start_date, end_date, basic_amount, total_amount, zoho_status, match_source, warning)
     VALUES ($1, '', 'Jones Lang LaSalle Property Consultants (India) Private Limited', $2, $3, $4, $5, $6, $7, $8, $9, 'no_pi', 'manual', 'No PI in Zoho Books for this PO yet – ask accounts to raise it')
     ON CONFLICT (id) DO UPDATE SET po_number = EXCLUDED.po_number, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
       basic_amount = EXCLUDED.basic_amount, total_amount = EXCLUDED.total_amount, synced_at = now()`,
    [id, buildingId, b.name, b.city, poNumber, startDate, defaultEndDate(startDate), basicAmount, Math.round(basicAmount * 118) / 100]);
  return id;
}

async function foldManualContracts(db: Queryable) {
  const manual = (await db.query<{ id: string; building_id: string }>(`SELECT id, building_id FROM contracts WHERE match_source = 'manual'`)).rows;
  for (const m of manual) {
    const real = (await db.query<{ id: string }>(
      `SELECT id FROM contracts WHERE match_source <> 'manual' AND COALESCE(building_override, building_id) = $1 ORDER BY pi_date DESC NULLS LAST LIMIT 1`, [m.building_id])).rows[0];
    if (!real) continue;
    await db.query(`INSERT INTO contract_quarters (contract_id, quarter_key, wcc_no, wcc_sent_on, wcc_sent_to, wcc_signed_on, invoice_id, invoice_number)
      SELECT $2, quarter_key, wcc_no, wcc_sent_on, wcc_sent_to, wcc_signed_on, invoice_id, invoice_number FROM contract_quarters WHERE contract_id = $1
      ON CONFLICT DO NOTHING`, [m.id, real.id]);
    await db.query(`UPDATE documents SET contract_id = $2, seq = nextval('change_seq') WHERE contract_id = $1`, [m.id, real.id]);
    await db.query(`DELETE FROM contract_quarters WHERE contract_id = $1`, [m.id]);
    await db.query(`DELETE FROM contracts WHERE id = $1`, [m.id]);
  }
}

interface ContractRow {
  id: string; number: string; customer_name: string; building_id: string | null; location_name: string; city: string; tier: number | null;
  total_equipments: number | null; po_number: string; po_date: string | null; start_date: string; building_override: string | null; end_date: string; basic_amount: string; total_amount: string;
  quantity: string; zoho_status: string; invoices: StoredInvoice[]; synced_at: string; match_source: string; warning: string;
}

/** Every contract with its four quarters and where each stands today. */
export async function billingOverview(db: Queryable, today = todayISO()) {
  const contracts = (await db.query<ContractRow>(`SELECT * FROM contracts ORDER BY city, location_name`)).rows;
  const sites = new Map((await db.query<{ id: string; name: string; city: string }>(`SELECT id, name, city FROM buildings`)).rows.map((b) => [b.id, b]));
  const units = (await db.query<{ building_id: string; n: string }>(`SELECT building_id, count(*) n FROM assets WHERE status NOT IN ('removed', 'not_on_site') GROUP BY building_id`)).rows;
  const unitCount = new Map(units.map((u) => [u.building_id, Number(u.n)]));
  const done = (await db.query<{ building_id: string; asset_id: string; d: string }>(
    `SELECT building_id, asset_id, inspection_date d FROM inspections WHERE status = 'finalized'`)).rows;
  const visits = (await db.query<{ building_id: string; visit_date: string }>(`SELECT building_id, visit_date FROM visits WHERE status <> 'cancelled'`)).rows;
  const synced = (await db.query<{ value: unknown; at: string }>(`SELECT value, at FROM app_flags WHERE key = 'billing_synced'`)).rows[0] ?? null;
  const qrows = (await db.query<QuarterRow>(`SELECT * FROM contract_quarters`)).rows;
  const qrec = new Map(qrows.map((r) => [`${r.contract_id}|${r.quarter_key}`, r]));
  const qdocs = (await db.query<{ id: string; kind: string; contract_id: string; quarter_key: string; file_name: string; created_at: string }>(
    `SELECT id, kind, contract_id, quarter_key, file_name, created_at FROM documents WHERE contract_id IS NOT NULL AND NOT deleted ORDER BY created_at DESC`)).rows;

  const rows = contracts.map((c) => {
    const site = c.building_id ? sites.get(c.building_id) ?? null : null;
    const basic = Number(c.basic_amount);
    const ours = new Map(qrows.filter((r) => r.contract_id === c.id && r.invoice_id).map((r) => [r.invoice_id!, r.quarter_key]));
    const quarters = splitIntoQuarters(basic, c.start_date).map((q) => {
      const rec = qrec.get(`${c.id}|${q.quarter.key}`) ?? null;
      // An invoice we raised belongs to its quarter; any other goes by its date.
      const inv = c.invoices.find((i) => ours.get(i.id) === q.quarter.key)
        ?? c.invoices.find((i) => !ours.has(i.id) && quarterOf(i.date).key === q.quarter.key)
        ?? (rec?.invoice_id ? { id: rec.invoice_id, number: rec.invoice_number ?? '', date: rec.updated_at.slice(0, 10), status: 'draft', total: 0, balance: 0, emailed: false, einvoice: null, files: [] } : null);
      const docs = qdocs.filter((d) => d.contract_id === c.id && d.quarter_key === q.quarter.key);
      const doc = (kind: string) => docs.find((d) => d.kind === kind) ?? null;
      const inQ = (d: string) => d >= q.quarter.from && d <= q.quarter.to;
      const inQuarter = site ? done.filter((x) => x.building_id === site.id && x.d && inQ(x.d)) : [];
      const inspected = new Set(inQuarter.map((x) => x.asset_id)).size;
      const lastInspected = inQuarter.map((x) => x.d).sort().pop() ?? null;
      const total = site ? unitCount.get(site.id) ?? 0 : 0;
      const st = quarterState({
        visitPlanned: !!site && visits.some((v) => v.building_id === site.id && inQ(String(v.visit_date))),
        unitsTotal: total, unitsInspected: inspected, reportReady: !!(doc('wcc') && doc('site_report')),
        wccSentOn: rec?.wcc_sent_on ?? null, wccSignedOn: rec?.wcc_signed_on ?? (doc('wcc_signed') ? doc('wcc_signed')!.created_at.slice(0, 10) : null),
        invoice: inv ? { number: inv.number, date: inv.date, status: inv.status, submittedOn: rec?.invoice_sent_on ?? (inv.emailed ? inv.date : null), balance: inv.balance, total: inv.total } : null,
      }, today);
      const expected = Math.round(q.amount * 1.18 * 100) / 100;
      return {
        key: q.quarter.key, label: quarterLabel(q.quarter), from: q.quarter.from, to: q.quarter.to, amount: q.amount,
        stage: st.stage, stageLabel: STAGE_LABELS[st.stage], next: st.next, alert: st.alert, unitsInspected: inspected, unitsTotal: total,
        invoice: inv, invoiceMismatch: inv && inv.total && Math.abs(inv.total - expected) > 2 ? `Invoice ₹${inv.total} but this quarter is ₹${expected}` : null,
        invoiceSentOn: rec?.invoice_sent_on ?? null, invoiceSentBy: rec?.invoice_sent_by ?? null,
        lastInspected, wccNo: rec?.wcc_no ?? null, wccSentTo: rec?.wcc_sent_to ?? '', wccSentOn: rec?.wcc_sent_on ?? null,
        wccSignedOn: rec?.wcc_signed_on ?? (doc('wcc_signed') ? doc('wcc_signed')!.created_at.slice(0, 10) : null),
        docs: { report: doc('site_report'), wcc: doc('wcc'), signed: doc('wcc_signed') },
      };
    });
    return {
      id: c.id, piNumber: c.number, customer: c.customer_name, site: site ? { id: site.id, name: site.name, city: site.city } : null,
      locationName: c.location_name, city: c.city, tier: c.tier, totalEquipments: c.total_equipments, poNumber: c.po_number, poDate: c.po_date,
      manual: c.match_source === 'manual', invoiced: c.invoices.reduce((s, i) => s + (i.total || 0), 0),
      outstanding: c.invoices.reduce((s, i) => s + (i.balance || 0), 0),
      startDate: c.start_date, endDate: c.end_date, basicAmount: basic, totalAmount: Number(c.total_amount), zohoStatus: c.zoho_status, quarters,
      matchedBy: c.match_source, warning: c.warning,
    };
  });
  return { synced, contracts: rows };
}

interface QuarterRow { contract_id: string; quarter_key: string; invoice_sent_on?: string | null; invoice_sent_by?: string | null; wcc_no: string | null; wcc_sent_on: string | null; wcc_sent_to: string; wcc_signed_on: string | null; invoice_id: string | null; invoice_number: string | null; updated_at: string }

async function upsertQuarter(db: Queryable, contractId: string, qk: string, set: Partial<Omit<QuarterRow, 'contract_id' | 'quarter_key' | 'updated_at'>>) {
  const cols = Object.keys(set);
  await db.query(`INSERT INTO contract_quarters (contract_id, quarter_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [contractId, qk]);
  if (cols.length) await db.query(`UPDATE contract_quarters SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, updated_at = now() WHERE contract_id = $1 AND quarter_key = $2`,
    [contractId, qk, ...cols.map((c) => (set as Record<string, unknown>)[c])]);
}

export async function contractById(db: Queryable, id: string) {
  const c = (await db.query<ContractRow & { customer_id: string }>(`SELECT * FROM contracts WHERE id = $1`, [id])).rows[0];
  if (!c) throw new Error('Contract not found');
  return c;
}

/** The WCC's running number, given once per site-quarter: THCS/WCC/2026-27/NNN (001-015 were issued by hand on 23 Nov 2026). */
export async function wccNumber(db: Queryable, contractId: string, qk: string, fyLabelShort: string, given?: string): Promise<string> {
  const have = (await db.query<{ wcc_no: string | null }>(`SELECT wcc_no FROM contract_quarters WHERE contract_id = $1 AND quarter_key = $2`, [contractId, qk])).rows[0]?.wcc_no;
  if (have) return have;
  // Certificates made before the app did it (THCS/WCC/2026-27/001-015) keep the number already printed on them.
  if (given && /^THCS\/WCC\/\d{4}-\d{2}\/\d{3}$/.test(given)) { await upsertQuarter(db, contractId, qk, { wcc_no: given }); return given; }
  const all = (await db.query<{ wcc_no: string }>(`SELECT wcc_no FROM contract_quarters WHERE wcc_no IS NOT NULL`)).rows;
  const max = Math.max(15, ...all.map((r) => Number(r.wcc_no.split('/').pop()) || 0));
  const no = `THCS/WCC/${fyLabelShort}/${String(max + 1).padStart(3, '0')}`;
  await upsertQuarter(db, contractId, qk, { wcc_no: no });
  return no;
}

/** A report / WCC / signed WCC for a site-quarter, kept with the site's documents. Signing moves the quarter on. */
export async function saveQuarterDoc(db: Queryable, contractId: string, qk: string, kind: 'site_report' | 'wcc' | 'wcc_signed', file: { name: string; mime: string; data: Buffer }, by: { id: string; name: string }) {
  const c = await contractById(db, contractId);
  const site = c.building_override ?? c.building_id;
  if (!site) throw new Error('This contract is not matched to a site yet');
  const b = (await db.query<{ client_id: string }>(`SELECT client_id FROM buildings WHERE id = $1`, [site])).rows[0];
  await db.query(`UPDATE documents SET deleted = true, seq = nextval('change_seq') WHERE contract_id = $1 AND quarter_key = $2 AND kind = $3 AND NOT deleted`, [contractId, qk, kind]);
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO documents (id, client_id, building_id, kind, number, doc_date, note, file_name, mime, size, data, created_by, created_by_name, contract_id, quarter_key)
    VALUES ($1,$2,$3,$4,'',$5,'',$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, b.client_id, site, kind, todayISO(), file.name, file.mime, file.data.length, file.data, by.id, by.name, contractId, qk]);
  if (kind === 'wcc_signed') await upsertQuarter(db, contractId, qk, { wcc_signed_on: todayISO() });
  return id;
}

/**
 * The quarter's invoice went to JLL (Mam, 2 Dec 2026: "give an option of invoice marked as sent"). A draft in Zoho is
 * marked Sent there too, so Books and the app agree; the date is kept for the 10-day rule and the tracker.
 */
export async function markInvoiceSent(db: Queryable, contractId: string, qk: string, on: string, by: string) {
  const q = (await billingOverview(db)).contracts.find((c) => c.id === contractId)?.quarters.find((x) => x.key === qk);
  if (!q?.invoice) throw new Error('This quarter has no invoice yet');
  let zoho = '';
  if (q.invoice.status === 'draft' && zohoConfigured()) {
    await booksPost(`/invoices/${q.invoice.id}/status/sent`, {});
    zoho = 'marked Sent in Zoho';
    await db.query(`UPDATE contracts SET invoices = (SELECT jsonb_agg(CASE WHEN x->>'id' = $2 THEN jsonb_set(x, '{status}', '"sent"') ELSE x END) FROM jsonb_array_elements(invoices) x) WHERE id = $1`, [contractId, q.invoice.id]);
  }
  await upsertQuarter(db, contractId, qk, { invoice_sent_on: on, invoice_sent_by: by });
  return { ok: true, zoho };
}

/**
 * Books ⇄ app (Mam, 2 Dec 2026: "sync Books attachment and our app"): every paper the app holds for the quarter — the
 * PO, the signed WCC (else the WCC) and the report — goes onto the Zoho invoice if it is not there yet (by file name),
 * and the invoice's file list is read back so both sides show the same set.
 */
export async function syncInvoiceFiles(db: Queryable, contractId: string, qk: string) {
  const c = await contractById(db, contractId);
  const q = (await billingOverview(db)).contracts.find((x) => x.id === contractId)?.quarters.find((x) => x.key === qk);
  if (!q?.invoice?.id) throw new Error('This quarter has no invoice in Zoho yet');
  const invoiceId = q.invoice.id;
  const site = c.building_override ?? c.building_id;
  const ours = (await db.query<{ kind: string; file_name: string; mime: string; data: Uint8Array }>(
    `SELECT DISTINCT ON (kind) kind, file_name, mime, data FROM documents WHERE NOT deleted AND data IS NOT NULL AND (
       (kind = 'purchase_order' AND building_id = $1) OR (contract_id = $2 AND quarter_key = $3 AND kind IN ('wcc_signed', 'wcc', 'site_report')))
     ORDER BY kind, created_at DESC`, [site, contractId, qk])).rows;
  const wanted = ours.filter((f) => !(f.kind === 'wcc' && ours.some((x) => x.kind === 'wcc_signed')));
  const have = await invoiceFiles(invoiceId);
  const kinds = new Set(have.flatMap((h) => invoiceFileKinds(h.name)));
  const b = site ? (await db.query<{ name: string; city: string }>(`SELECT name, city FROM buildings WHERE id = $1`, [site])).rows[0] : null;
  const attached: string[] = []; const failed: string[] = [];
  for (const f of wanted) {
    // Accounts name files their own way, so a paper counts as there when Zoho already has one of its kind.
    const there = f.kind === 'purchase_order' ? kinds.has('po') : f.kind === 'site_report' ? kinds.has('report')
      : f.kind === 'wcc' ? kinds.has('wcc') || kinds.has('wcc_signed') : kinds.has('wcc_signed');
    if (there) continue;
    const name = f.kind === 'wcc_signed' && b ? `${b.city} - ${b.name} - Work Completion Certificate - signed.pdf` : f.file_name || `${f.kind}.pdf`;
    try { await attachToInvoice(invoiceId, name, f.mime || 'application/pdf', f.data); attached.push(name); } catch (e) { failed.push(`${name}: ${(e as Error).message}`); }
  }
  const files = attached.length ? await invoiceFiles(invoiceId) : have;
  await db.query(`UPDATE contracts SET invoices = (SELECT jsonb_agg(CASE WHEN x->>'id' = $2 THEN jsonb_set(x, '{files}', $3::jsonb) ELSE x END) FROM jsonb_array_elements(invoices) x) WHERE id = $1`,
    [contractId, invoiceId, JSON.stringify(files)]);
  return { attached, failed, files };
}

export async function markWccSent(db: Queryable, contractId: string, qk: string, to: string) {
  await upsertQuarter(db, contractId, qk, { wcc_sent_on: todayISO(), wcc_sent_to: to });
}

/**
 * The quarter's draft invoice in Zoho Books, from the PI: same item, a quarter of the yearly amount, the PO number and
 * the inspection date; the PO, signed WCC and report attached so the Invoice Converter can merge them into one PDF.
 * Draft only: accounts review it, sign it and push the e-invoice from the Invoice Converter.
 */
export async function createQuarterInvoice(db: Queryable, contractId: string, qk: string, inspectionDate: string) {
  const c = await contractById(db, contractId);
  const rec = (await db.query<QuarterRow>(`SELECT * FROM contract_quarters WHERE contract_id = $1 AND quarter_key = $2`, [contractId, qk])).rows[0];
  if (rec?.invoice_id) return { id: rec.invoice_id, number: rec.invoice_number ?? '', existing: true };
  const q = splitIntoQuarters(Number(c.basic_amount), c.start_date).find((x) => x.quarter.key === qk);
  if (!q) throw new Error('That quarter is not part of this contract');
  const so = (await books<{ salesorder: Record<string, any> }>(`/salesorders/${contractId}`)).salesorder;
  const line = (so.line_items as any[]).find((l) => ITEM_IDS.includes(l.item_id)) ?? so.line_items[0];
  const canLink = Number(line.quantity_invoiced ?? 0) < Number(line.quantity ?? 1);
  const month = new Date(`${inspectionDate}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const body = {
    customer_id: so.customer_id, reference_number: so.salesorder_number, date: todayISO(), place_of_supply: so.place_of_supply,
    location_id: so.location_id, salesperson_id: so.salesperson_id || undefined,
    line_items: [{
      item_id: line.item_id, ...(canLink ? { salesorder_item_id: line.line_item_id } : {}),
      description: `${String(line.description ?? '').trim()}\nQuarterly inspection – ${month}`, quantity: 1, rate: q.amount,
      tax_id: line.tax_id, hsn_or_sac: line.hsn_or_sac,
    }],
    custom_fields: [{ api_name: 'cf_purchase_order_number', value: c.po_number }, { api_name: 'cf_training_date', value: inspectionDate }],
    notes: so.notes, terms: so.terms,
  };
  const inv = (await booksPost<{ invoice: { invoice_id: string; invoice_number: string } }>('/invoices', body)).invoice;
  await upsertQuarter(db, contractId, qk, { invoice_id: inv.invoice_id, invoice_number: inv.invoice_number });
  // Attach the PO, the signed WCC and the report (whatever the site has).
  const site = c.building_override ?? c.building_id;
  const files = (await db.query<{ kind: string; file_name: string; mime: string; data: Uint8Array }>(
    `SELECT kind, file_name, mime, data FROM documents WHERE NOT deleted AND data IS NOT NULL AND (
       (kind = 'purchase_order' AND building_id = $1) OR (contract_id = $2 AND quarter_key = $3 AND kind IN ('wcc_signed', 'site_report')))
     ORDER BY CASE kind WHEN 'purchase_order' THEN 1 WHEN 'wcc_signed' THEN 2 ELSE 3 END, created_at DESC`, [site, contractId, qk])).rows;
  const seen = new Set<string>(); const attached: string[] = []; const failed: string[] = [];
  for (const f of files) {
    if (seen.has(f.kind)) continue; seen.add(f.kind);
    try { await attachToInvoice(inv.invoice_id, f.file_name || `${f.kind}.pdf`, f.mime || 'application/pdf', f.data); attached.push(f.kind); }
    catch (e) { failed.push(`${f.kind}: ${(e as Error).message}`); }
  }
  return { id: inv.invoice_id, number: inv.invoice_number, attached, failed, existing: false };
}

/** Email the WCC (and the report) to the site SPOC from the team mailbox (SMTP_URL / MAIL_FROM), CC the sender. */
export async function sendWccMail(db: Queryable, contractId: string, qk: string, to: string, cc: string) {
  const { config } = await import('../config.ts');
  if (!config.smtpUrl) throw new Error('Email is not set up yet (SMTP_URL)');
  const nodemailer = (await import('nodemailer')).default;
  const c = await contractById(db, contractId);
  const site = c.building_override ?? c.building_id;
  const b = (await db.query<{ name: string; city: string }>(`SELECT name, city FROM buildings WHERE id = $1`, [site])).rows[0];
  const files = (await db.query<{ kind: string; file_name: string; mime: string; data: Uint8Array }>(
    `SELECT kind, file_name, mime, data FROM documents WHERE contract_id = $1 AND quarter_key = $2 AND kind IN ('wcc', 'site_report') AND NOT deleted ORDER BY kind DESC`, [contractId, qk])).rows;
  if (!files.some((f) => f.kind === 'wcc')) throw new Error('Make the WCC first');
  await nodemailer.createTransport(config.smtpUrl).sendMail({
    from: config.mailFrom, to, cc: cc || undefined,
    subject: `Work Completion Certificate – ${b.name}, ${b.city} – for signature`,
    text: `Dear Sir / Madam,\n\nPlease find attached the Work Completion Certificate for the emergency equipment inspection at ${b.name}, ${b.city}` +
      `${c.po_number ? ` (PO ${c.po_number})` : ''}, along with the inspection report.\n\nKindly sign and stamp the certificate and send the signed copy back to us by reply to this email.\n\nRegards,\nThink Health Care and Safety\n+91 98231 01908`,
    attachments: files.map((f) => ({ filename: f.file_name, content: Buffer.from(f.data), contentType: f.mime })),
  });
  await markWccSent(db, contractId, qk, to);
}

/**
 * Everything the client got for one site-quarter as ONE PDF (Sumit, 1 Dec 2026): the Zoho invoice, the PO, the signed
 * WCC (else the WCC) and the inspection report, in that order. A photographed PO becomes an A4 page.
 */
export async function quarterBundle(db: Queryable, contractId: string, qk: string): Promise<{ pdf: Uint8Array; name: string; parts: string[] }> {
  const { PDFDocument } = await import('pdf-lib');
  const c = await contractById(db, contractId);
  const site = c.building_override ?? c.building_id;
  const b = site ? (await db.query<{ name: string; city: string }>(`SELECT name, city FROM buildings WHERE id = $1`, [site])).rows[0] : null;
  const row = (await billingOverview(db)).contracts.find((x) => x.id === contractId)?.quarters.find((q) => q.key === qk);
  const out = await PDFDocument.create();
  const parts: string[] = [];
  const addPdf = async (label: string, bytes: Uint8Array) => {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
    parts.push(label);
  };
  const addImage = async (label: string, bytes: Uint8Array, mime: string) => {
    const img = mime.includes('png') ? await out.embedPng(bytes) : await out.embedJpg(bytes);
    const page = out.addPage([595.28, 841.89]); const m = 28;
    const k = Math.min((595.28 - 2 * m) / img.width, (841.89 - 2 * m) / img.height);
    page.drawImage(img, { x: (595.28 - img.width * k) / 2, y: (841.89 - img.height * k) / 2, width: img.width * k, height: img.height * k });
    parts.push(label);
  };
  const addFile = async (label: string, f: { mime: string; data: Uint8Array } | undefined) => {
    if (!f?.data) return;
    try { if (f.mime === 'application/pdf') await addPdf(label, f.data); else if (/image\/(png|jpe?g)/.test(f.mime)) await addImage(label, f.data, f.mime); } catch { /* a broken file is skipped */ }
  };
  if (row?.invoice?.id && zohoConfigured()) { try { await addPdf('Invoice', await booksPdf(`/invoices/${row.invoice.id}`)); } catch { /* invoice PDF unavailable */ } }
  const doc = async (sql: string, params: unknown[]) => (await db.query<{ mime: string; data: Uint8Array }>(sql, params)).rows[0];
  await addFile('PO', await doc(`SELECT mime, data FROM documents WHERE building_id = $1 AND kind = 'purchase_order' AND NOT deleted AND data IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [site]));
  const signed = await doc(`SELECT mime, data FROM documents WHERE contract_id = $1 AND quarter_key = $2 AND kind = 'wcc_signed' AND NOT deleted ORDER BY created_at DESC LIMIT 1`, [contractId, qk]);
  await addFile(signed ? 'Signed WCC' : 'WCC', signed ?? await doc(`SELECT mime, data FROM documents WHERE contract_id = $1 AND quarter_key = $2 AND kind = 'wcc' AND NOT deleted ORDER BY created_at DESC LIMIT 1`, [contractId, qk]));
  await addFile('Report', await doc(`SELECT mime, data FROM documents WHERE contract_id = $1 AND quarter_key = $2 AND kind = 'site_report' AND NOT deleted ORDER BY created_at DESC LIMIT 1`, [contractId, qk]));
  if (!parts.length) throw new Error('Nothing to put together yet for this quarter');
  // JLL (invoice guideline, 20 Nov 2026): one PDF per invoice, named with the invoice number, invoice as the first sheet.
  const name = row?.invoice?.number && parts[0] === 'Invoice' ? `${row.invoice.number}.pdf` : `${b?.city ?? ''} - ${b?.name ?? c.location_name} - ${row?.label.split(' · ')[1] ?? qk} - All documents.pdf`;
  return { pdf: await out.save(), name, parts };
}
