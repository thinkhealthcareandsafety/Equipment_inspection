/**
 * Billing pipeline (Sumit, 1 Dec 2026): contracts come from Zoho Books PIs (sales orders) for the inspection item, each
 * split into four quarterly instalments; each quarter's stage comes from the app's own inspections and visits plus the
 * Zoho invoices raised against that PI. Read-only towards Zoho in this step.
 */
import {
  defaultEndDate, matchSite, parsePiLine, poKey, quarterOf, quarterLabel, quarterState, splitIntoQuarters, STAGE_LABELS, todayISO, type SiteRef,
} from '@think/shared';
import type { Queryable } from '../db.ts';
import { books, pages, zohoConfigured } from './zohoBooks.ts';

/** The Zoho item(s) billed for equipment inspections ("Annual Inspection JLL"). More can be added in env, comma-separated. */
const ITEM_IDS = (process.env.ZOHO_INSPECTION_ITEM_IDS ?? '982417000019052645').split(',').map((s) => s.trim()).filter(Boolean);

interface ZohoSo { salesorder_id: string; salesorder_number: string; date: string; status: string; customer_id: string; customer_name: string; total: number }
interface ZohoInvoice { invoice_id: string; invoice_number: string; date: string; status: string; total: number; balance: number; reference_number: string; cf_purchase_order_number?: string; is_emailed?: boolean }
interface StoredInvoice { id: string; number: string; date: string; status: string; total: number; balance: number; emailed: boolean }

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
    const stored: StoredInvoice[] = invs.map((i) => ({ id: i.invoice_id, number: i.invoice_number, date: i.date, status: i.status, total: i.total, balance: i.balance, emailed: !!i.is_emailed }));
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
  await db.query(`INSERT INTO app_flags (key, value, at) VALUES ('billing_synced', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now()`,
    [JSON.stringify({ contracts: sos.size, matched, unmatched })]);
  return { contracts: sos.size, matched, unmatched };
}

interface ContractRow {
  id: string; number: string; customer_name: string; building_id: string | null; location_name: string; city: string; tier: number | null;
  total_equipments: number | null; po_number: string; start_date: string; end_date: string; basic_amount: string; total_amount: string;
  quantity: string; zoho_status: string; invoices: StoredInvoice[]; synced_at: string; match_source: string; warning: string;
}

/** Every contract with its four quarters and where each stands today. */
export async function billingOverview(db: Queryable, today = todayISO()) {
  const contracts = (await db.query<ContractRow>(`SELECT * FROM contracts ORDER BY city, location_name`)).rows;
  const sites = new Map((await db.query<{ id: string; name: string; city: string }>(`SELECT id, name, city FROM buildings`)).rows.map((b) => [b.id, b]));
  const units = (await db.query<{ building_id: string; n: string }>(`SELECT building_id, count(*) n FROM assets WHERE status <> 'removed' GROUP BY building_id`)).rows;
  const unitCount = new Map(units.map((u) => [u.building_id, Number(u.n)]));
  const done = (await db.query<{ building_id: string; asset_id: string; d: string }>(
    `SELECT building_id, asset_id, inspection_date d FROM inspections WHERE status = 'finalized'`)).rows;
  const visits = (await db.query<{ building_id: string; visit_date: string }>(`SELECT building_id, visit_date FROM visits WHERE status <> 'cancelled'`)).rows;
  const synced = (await db.query<{ value: unknown; at: string }>(`SELECT value, at FROM app_flags WHERE key = 'billing_synced'`)).rows[0] ?? null;

  const rows = contracts.map((c) => {
    const site = c.building_id ? sites.get(c.building_id) ?? null : null;
    const basic = Number(c.basic_amount);
    const quarters = splitIntoQuarters(basic, c.start_date).map((q) => {
      const inv = c.invoices.find((i) => quarterOf(i.date).key === q.quarter.key) ?? null;
      const inQ = (d: string) => d >= q.quarter.from && d <= q.quarter.to;
      const inspected = site ? new Set(done.filter((x) => x.building_id === site.id && x.d && inQ(x.d)).map((x) => x.asset_id)).size : 0;
      const total = site ? unitCount.get(site.id) ?? 0 : 0;
      const st = quarterState({
        visitPlanned: !!site && visits.some((v) => v.building_id === site.id && inQ(String(v.visit_date))),
        unitsTotal: total, unitsInspected: inspected, reportReady: total > 0 && inspected >= total, wccSentOn: null, wccSignedOn: null,
        invoice: inv ? { number: inv.number, date: inv.date, status: inv.status, submittedOn: inv.emailed ? inv.date : null, balance: inv.balance, total: inv.total } : null,
      }, today);
      const expected = Math.round(q.amount * 1.18 * 100) / 100;
      return {
        key: q.quarter.key, label: quarterLabel(q.quarter), from: q.quarter.from, to: q.quarter.to, amount: q.amount,
        stage: st.stage, stageLabel: STAGE_LABELS[st.stage], next: st.next, alert: st.alert, unitsInspected: inspected, unitsTotal: total,
        invoice: inv, invoiceMismatch: inv && Math.abs(inv.total - expected) > 2 ? `Invoice ₹${inv.total} but this quarter is ₹${expected}` : null,
      };
    });
    return {
      id: c.id, piNumber: c.number, customer: c.customer_name, site: site ? { id: site.id, name: site.name, city: site.city } : null,
      locationName: c.location_name, city: c.city, tier: c.tier, totalEquipments: c.total_equipments, poNumber: c.po_number,
      startDate: c.start_date, endDate: c.end_date, basicAmount: basic, totalAmount: Number(c.total_amount), zohoStatus: c.zoho_status, quarters,
      matchedBy: c.match_source, warning: c.warning,
    };
  });
  return { synced, contracts: rows };
}
