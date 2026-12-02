/**
 * Contracts and billing (Sumit, 1 Dec 2026). A client's yearly purchase order is a Zoho Books PI (sales order) per site,
 * e.g. "Performa-25-1120", ₹1,33,000 + GST for ETV Parcel 9. It is billed in four equal quarterly instalments
 * (40,000 → 10,000 × Q1..Q4), one invoice per inspection quarter.
 *
 * Each quarter of a contract moves through the same steps, and most of them fill themselves from what already happens:
 *   Due → Scheduled → Inspected → Report ready → WCC sent → WCC signed → Invoice drafted → Invoice submitted → Paid
 * An invoice must be submitted to the client within 10 days of its invoice date (Sumit's rule), so the page counts down.
 *
 * Pure functions only: the server reads Zoho and the database, and these decide.
 */
import { diffDays, todayISO } from './dates.ts';
import { quarterOf, shiftQuarter, type Quarter } from './quarters.ts';

/** What a PI line's description says, e.g. "Location City: Bengaluru\nLocation Name: ETV Parcel 9\nTier: 3\nTotal Equipments: 56". */
export interface PiLineInfo { city: string; locationName: string; tier: number | null; totalEquipments: number | null }

export function parsePiLine(description: string): PiLineInfo {
  const get = (label: string) => new RegExp(`${label}\\s*:\\s*(.+)`, 'i').exec(description)?.[1]?.trim() ?? '';
  const num = (s: string) => { const n = Number(s.replace(/[^\d.]/g, '')); return s && Number.isFinite(n) ? n : null; };
  return { city: get('Location City'), locationName: get('Location Name'), tier: num(get('Tier')), totalEquipments: num(get('Total Equipments?')) };
}

/** Lower-case, no punctuation, "parcel 8" == "8d" style aliases handled by `SITE_ALIASES`. */
const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

/** Names used on POs / PIs for sites that the app calls something else. Keys and values are normalised names. */
export const SITE_ALIASES: Record<string, string> = {
  'etv parcel 8': 'etv 8d', 'etv p8': 'etv 8d', 'etv parcel 8d': 'etv 8d',
  'etv p9': 'etv parcel 9', 'etv p5': 'etv parcel 5', 'etv 9': 'etv parcel 9', 'etv 5': 'etv parcel 5',
  'nirlon knowledge park': 'nkp', 'nirlon': 'nkp',
  'embassy oxygen noida': 'embassy oxygen', 'noida': 'embassy oxygen',
  'aero city': 'aerocity', 'jp morgan towers': 'jpmt', 'jpmc towers': 'jpmt',
  'sattva windsor': 'windsor', 'prestige platina 3': 'platina 3', 'platina': 'platina 3',
};

export interface SiteRef { id: string; name: string; city: string }

/** The building a PI line is for: exact name, then alias, then a unique "contains" match within the same city. */
export function matchSite(info: Pick<PiLineInfo, 'city' | 'locationName'>, sites: SiteRef[]): SiteRef | null {
  // "Paradigm Tower" / "Magnus Building" name the same site as "Paradigm" / "Magnus".
  const want = norm(info.locationName).replace(/\b(tower|towers|building|bldg|campus)\b/g, '').replace(/\s+/g, ' ').trim();
  if (!want) return null;
  const target = SITE_ALIASES[want] ?? want;
  const exact = sites.filter((s) => norm(s.name) === target);
  if (exact.length === 1) return exact[0];
  const city = norm(info.city);
  const sameCity = (s: SiteRef) => !city || norm(s.city) === city || (city === 'bangalore' && norm(s.city) === 'bengaluru');
  if (exact.length > 1) return exact.find(sameCity) ?? null;
  const loose = sites.filter((s) => sameCity(s) && (norm(s.name).includes(target) || target.includes(norm(s.name))) && norm(s.name).length >= 3);
  return loose.length === 1 ? loose[0] : null;
}

export interface Instalment { n: 1 | 2 | 3 | 4; quarter: Quarter; amount: number }

/** Four equal quarterly instalments from the contract's start date; paise rounding goes to the last one. */
export function splitIntoQuarters(basicAmount: number, startDate: string, count = 4): Instalment[] {
  const each = Math.floor((basicAmount * 100) / count) / 100;
  const first = quarterOf(startDate);
  return Array.from({ length: count }, (_, i) => ({
    n: (i + 1) as 1 | 2 | 3 | 4,
    quarter: shiftQuarter(first, i),
    amount: i === count - 1 ? Math.round((basicAmount - each * (count - 1)) * 100) / 100 : each,
  }));
}

/** Contract end: one year after the start (inclusive), unless the PO says otherwise. */
export function defaultEndDate(startDate: string): string {
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export const STAGES = ['due', 'scheduled', 'inspected', 'report_ready', 'wcc_sent', 'wcc_signed', 'invoice_drafted', 'invoice_submitted', 'paid'] as const;
export type Stage = typeof STAGES[number];
export const STAGE_LABELS: Record<Stage, string> = {
  due: 'Due', scheduled: 'Scheduled', inspected: 'Inspected', report_ready: 'Report ready', wcc_sent: 'WCC sent',
  wcc_signed: 'WCC signed', invoice_drafted: 'Invoice drafted', invoice_submitted: 'Invoice submitted', paid: 'Paid',
};

/** What is known about one site-quarter. Dates are YYYY-MM-DD. */
export interface QuarterFacts {
  visitPlanned: boolean;
  unitsTotal: number;
  unitsInspected: number;
  reportReady: boolean;
  wccSentOn: string | null;
  wccSignedOn: string | null;
  invoice: { number: string; date: string; status: string; submittedOn: string | null; balance: number; total: number } | null;
}

export interface QuarterState {
  stage: Stage;
  /** The next thing to do, in plain words. */
  next: string;
  /** Overdue warning, e.g. "WCC not back for 5 days" or "Submit invoice in 4 days". */
  alert: { level: 'ok' | 'warn' | 'late'; text: string } | null;
}

export const SUBMIT_WITHIN_DAYS = 10;
export const WCC_REMIND_AFTER_DAYS = 3;

export function quarterState(f: QuarterFacts, today: string = todayISO(), submitWithin = SUBMIT_WITHIN_DAYS): QuarterState {
  const inv = f.invoice;
  if (inv && inv.total > 0 && inv.balance <= 0) return { stage: 'paid', next: 'Nothing to do', alert: null };
  if (inv && (inv.submittedOn || /sent|viewed|overdue|partially/i.test(inv.status))) {
    return { stage: 'invoice_submitted', next: 'Follow up payment', alert: null };
  }
  if (inv) {
    const left = submitWithin - diffDays(today, inv.date);
    const alert = left < 0 ? { level: 'late' as const, text: `Submit invoice – ${-left} day${left === -1 ? '' : 's'} late` }
      : { level: left <= 3 ? 'warn' as const : 'ok' as const, text: `Submit invoice in ${left} day${left === 1 ? '' : 's'}` };
    return { stage: 'invoice_drafted', next: 'Merge, sign, e-invoice and submit to client', alert };
  }
  if (f.wccSignedOn) return { stage: 'wcc_signed', next: 'Create the quarter’s invoice', alert: null };
  if (f.wccSentOn) {
    const waited = diffDays(today, f.wccSentOn);
    return { stage: 'wcc_sent', next: 'Get the signed WCC from the SPOC',
      alert: waited >= WCC_REMIND_AFTER_DAYS ? { level: 'late', text: `WCC not back for ${waited} days – remind SPOC` } : null };
  }
  const allDone = f.unitsTotal > 0 && f.unitsInspected >= f.unitsTotal;
  if (allDone && f.reportReady) return { stage: 'report_ready', next: 'Send the WCC to the SPOC', alert: null };
  if (allDone) return { stage: 'inspected', next: 'Make the report and WCC', alert: null };
  if (f.visitPlanned || f.unitsInspected > 0) {
    return { stage: 'scheduled', next: f.unitsInspected ? `Finish inspection (${f.unitsInspected}/${f.unitsTotal})` : 'Inspect on the planned visit', alert: null };
  }
  return { stage: 'due', next: 'Plan the visit', alert: null };
}

/** The part of a PO number that identifies it: JLL's 10-digit order number at the end ("6572850 - OP - 4470300046" -> "4470300046"). */
export function poKey(po: string | null | undefined): string {
  const compact = (po ?? '').replace(/\s+/g, '');
  return compact.match(/(\d{10})$/)?.[1] ?? compact.toLowerCase();
}

/**
 * What a file on a Zoho invoice is, from its name (accounts name them their own way: "PO - 2026-01-553.pdf",
 * "6567134.pdf", "WCC_…_Equipment Inspection Report_…pdf", "Invoice 2026-01-593 signed.pdf").
 */
export type InvoiceFileKind = 'po' | 'wcc' | 'wcc_signed' | 'report' | 'invoice';
export function invoiceFileKinds(name: string): InvoiceFileKind[] {
  const n = name.toLowerCase();
  const out: InvoiceFileKind[] = [];
  if (/^invoice\b|tax invoice/.test(n)) return ['invoice'];
  if (/(^|[^a-z])po([^a-z]|$)|purchase.?order|^\d{6,7}(-op-\d{10})?\.pdf$/.test(n)) out.push('po');
  if (/wcc|completion/.test(n)) out.push(/signed/.test(n) ? 'wcc_signed' : 'wcc');
  if (/report/.test(n)) out.push('report');
  return out;
}
