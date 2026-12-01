/**
 * Billing (Sumit, 1 Dec 2026): every client PO (a Zoho Books PI) with its four quarterly instalments and where each
 * stands: Visit → Inspected → Report → WCC → Sent → Signed WCC → Invoice → E-invoice → Submitted → Paid.
 * Three views: the progress tracker (one quarter, every site × every step), the PO register (one line per PO: number,
 * value, SPOCs, invoices and e-invoices) and the quarter cards with every action. Read from /api/billing; "Refresh
 * from Zoho" re-reads the PIs and invoices.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Download, FileText, Mail, Phone, RefreshCw, Receipt } from 'lucide-react';
import { formatDate, inspectionMonths, quarterOf, todayISO, type SiteContact, type SiteDocument, type Stage } from '@think/shared';
import { api, getSession } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { buildSiteReportPdf, reportFonts } from '../lib/siteReportDownload.ts';
import { wccPdf } from '../lib/wccPdf.ts';
import { useDialogs } from '../components/Dialogs.tsx';
import { nextVisit, ScheduleSheet } from '../components/Plan.tsx';
import { useLiveQuery } from 'dexie-react-hooks';
import { Badge, Bar, Button, Card, Chip, cx, Empty, PageHeader, SearchField, Segmented, Stat, useToast } from '../components/ui.tsx';

interface EInvoice { status: string; label: string; ack: string; ackDate: string; irn: string }
interface Invoice { id: string; number: string; date: string; dueDate?: string; status: string; total: number; balance: number; emailed?: boolean; einvoice?: EInvoice | null }
interface Quarter {
  key: string; label: string; amount: number; stage: Stage; wccSentOn?: string | null; wccSignedOn?: string | null; stageLabel: string; next: string;
  alert: { level: 'ok' | 'warn' | 'late'; text: string } | null; unitsInspected: number; unitsTotal: number;
  invoice: Invoice | null; invoiceMismatch: string | null;
}
interface Contract {
  id: string; piNumber: string; customer: string; site: { id: string; name: string; city: string } | null; locationName: string; city: string;
  poNumber: string; poDate?: string | null; startDate: string; endDate: string; basicAmount: number; totalAmount: number; quarters: Quarter[]; warning: string;
  manual?: boolean; invoiced?: number; outstanding?: number;
}
interface Overview { synced: { value: { contracts: number; matched: number; unmatched: string[] }; at: string } | null; contracts: Contract[] }

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const inr0 = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const TONE: Record<Stage, 'slate' | 'blue' | 'violet' | 'amber' | 'brand' | 'green'> = {
  due: 'slate', scheduled: 'blue', inspected: 'violet', report_ready: 'violet', wcc_sent: 'amber', wcc_signed: 'brand',
  invoice_drafted: 'amber', invoice_submitted: 'blue', paid: 'green',
};
const ZOHO = 'https://books.zoho.in/app/60016330017#';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const monthYear = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(2, 4)}`;
const qShort = (label: string) => label.split(' · ')[0];
const isPushed = (e?: EInvoice | null) => !!e && /pushed|generated|success/i.test(e.status);

// ---------------- the site side: SPOCs and PO papers kept on each site page ----------------
interface SiteInfo { contacts: SiteContact[]; pos: SiteDocument[] }
function useSiteInfo() {
  return useLiveQuery(async () => {
    const [bs, docs] = await Promise.all([db.buildings.toArray(), db.documents.toArray()]);
    return new Map<string, SiteInfo>(bs.map((b) => [b.id, {
      contacts: b.contacts ?? [],
      pos: docs.filter((d) => d.buildingId === b.id && !d.deleted && d.kind === 'purchase_order').sort((a, b2) => (b2.date ?? '').localeCompare(a.date ?? '')),
    }]));
  }, []);
}

/** The PO as JLL writes it (6567120-OP-4470300028): the PO paper's number when it is the full form, else Zoho's. */
function poOf(c: Contract, info?: SiteInfo) {
  const clean = (s: string) => s.replace(/\s*-\s*/g, '-').trim();
  const doc = info?.pos.find((p) => p.fileName) ?? info?.pos[0];
  const verbal = /verbal/i.test(c.poNumber);
  const pi = c.poNumber && !verbal ? clean(c.poNumber) : '';
  const paper = doc?.number ? clean(doc.number) : '';
  const number = /^\d{6,7}-OP-\d{10}$/i.test(paper) ? paper : pi || paper;
  return { number, date: doc?.date ?? c.poDate ?? null, doc: doc?.fileName ? doc : null, verbal: verbal && !paper };
}

type View = 'tracker' | 'pos' | 'quarters';
type Filter = 'action' | 'this' | 'all';

export function Billing() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('this');
  const [mail, setMail] = useState(false);
  const [view, setView] = useState<View>(() => {
    try { const v = localStorage.getItem('think.billing.view'); return v === 'pos' || v === 'quarters' ? v : 'tracker'; } catch { return 'tracker'; }
  });
  const choose = (v: View) => { setView(v); try { localStorage.setItem('think.billing.view', v); } catch { /* private */ } };
  const sites = useSiteInfo();
  useEffect(() => { api<{ enabled: boolean }>('/billing/mail').then((m) => setMail(m.enabled)).catch(() => {}); }, []);
  const load = () => api<Overview>('/billing').then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);

  const refresh = async () => {
    setBusy(true); setError('');
    try {
      await api('/billing/sync', { method: 'POST' });
      if (mail) await api('/billing/check-signed', { method: 'POST' }).catch(() => {});
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const now = quarterOf().key;
  const shown = useMemo(() => (data?.contracts ?? []).filter((c) =>
    filter === 'all' ? true
      : filter === 'this' ? c.quarters.some((q) => q.key === now)
        : !!c.warning || c.quarters.some((q) => q.alert?.level === 'late' || q.alert?.level === 'warn' || q.invoiceMismatch)), [data, filter, now]);
  const synced = data?.synced ? new Date(data.synced.at) : null;

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="JLL · Equipment inspection" title="Billing"
        subtitle={synced ? `${data!.contracts.length} purchase orders · Zoho read ${formatDate(data!.synced!.at.slice(0, 10))}, ${synced.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : 'Purchase orders and quarterly invoices from Zoho Books'}
        actions={<Button icon={<RefreshCw className={cx('h-4 w-4', busy && 'animate-spin')} />} onClick={refresh} disabled={busy}>{busy ? 'Reading Zoho…' : 'Refresh from Zoho'}</Button>} />
      {error && <Card className="p-4 text-red-700">{error}</Card>}
      {data && data.contracts.length === 0 && (
        <Empty icon={<Receipt className="h-6 w-6" />} title="No contracts yet" action={<Button variant="primary" onClick={refresh} disabled={busy}>Read contracts from Zoho</Button>}>
          Contracts come from the PIs in Zoho Books for equipment inspection.
        </Empty>
      )}
      {data && data.contracts.length > 0 && (
        <>
          <Summary data={data} now={now} />
          <div className="max-w-[520px]" data-views>
            <Segmented<View> value={view} onChange={choose} options={[
              { value: 'tracker', label: 'Progress' }, { value: 'pos', label: 'Purchase orders' }, { value: 'quarters', label: 'Quarters' },
            ]} />
          </div>
        </>
      )}
      {data && data.contracts.length > 0 && view === 'tracker' && <Tracker data={data} mail={mail} sites={sites} onDone={() => void load()} />}
      {data && data.contracts.length > 0 && view === 'pos' && <PoRegister data={data} sites={sites} />}
      {data && data.contracts.length > 0 && view === 'quarters' && (
        <>
          <div className="flex flex-wrap gap-2">
            <Chip active={filter === 'this'} onClick={() => setFilter('this')}>This quarter</Chip>
            <Chip active={filter === 'action'} onClick={() => setFilter('action')}>Needs attention</Chip>
            <Chip active={filter === 'all'} onClick={() => setFilter('all')}>All contracts</Chip>
          </div>
          <div className="space-y-3">
            {shown.map((c) => (
              <Card key={c.id} className="p-4" data-contract={c.piNumber}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    {c.site ? <Link to={`/sites/${c.site.id}`} className="text-lg font-semibold hover:underline">{c.site.name}</Link>
                      : <span className="text-lg font-semibold text-red-700">Not matched: {c.locationName || '—'}</span>}
                    <span className="ml-2 text-sm text-slate-500">{c.site?.city ?? c.city}</span>
                    <div className="text-sm text-slate-500">{c.piNumber || 'No PI'} · PO {poOf(c, c.site ? sites?.get(c.site.id) : undefined).number || '—'} · {formatDate(c.startDate)} – {formatDate(c.endDate)}</div>
                  </div>
                  <div className="text-right"><div className="font-semibold">{inr(c.basicAmount)}<span className="text-sm font-normal text-slate-500"> / year</span></div>
                    <div className="text-xs text-slate-500">{inr(c.basicAmount / 4)} per quarter + GST</div></div>
                </div>
                {c.warning && <div className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-800"><AlertTriangle className="mt-0.5 h-4 w-4 flex-none" />{c.warning}</div>}
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {c.quarters.map((q) => (
                    <div key={q.key} className={cx('rounded-xl border p-3', q.key === now ? 'border-slate-400' : 'border-slate-200', q.alert?.level === 'late' && 'border-red-300 bg-red-50')}>
                      <div className="flex items-center justify-between text-xs text-slate-500"><span>{q.label}</span>{q.key === now && <span className="font-semibold text-slate-700">Now</span>}</div>
                      <div className="mt-1"><Badge tone={TONE[q.stage]} dot>{q.stageLabel}</Badge></div>
                      <div className="mt-1 text-sm">{inr(q.amount)}</div>
                      {q.invoice && <div className="text-xs text-slate-500">Invoice {q.invoice.number}{isPushed(q.invoice.einvoice) ? ' · e-invoice ✓' : ''}</div>}
                      {q.stage !== 'paid' && <div className="mt-1 text-xs text-slate-600">{q.next}</div>}
                      {q.alert && <div className={cx('mt-1 text-xs font-semibold', q.alert.level === 'late' ? 'text-red-700' : q.alert.level === 'warn' ? 'text-amber-700' : 'text-slate-600')}>{q.alert.text}</div>}
                      {q.invoiceMismatch && <div className="mt-1 text-xs font-semibold text-amber-700">{q.invoiceMismatch}</div>}
                      {c.site && <QuarterActions c={c} q={q as QuarterWithDocs} mail={mail} onDone={() => void load()} />}
                    </div>
                  ))}
                </div>
              </Card>
            ))}
            {shown.length === 0 && <Card className="p-4 text-slate-600">Nothing here.</Card>}
          </div>
        </>
      )}
    </div>
  );
}

/** Five numbers the boss asks about first: what the POs are worth, what is billed, e-invoiced, signed and unpaid. */
function Summary({ data, now }: { data: Overview; now: string }) {
  const cs = data.contracts.filter((c) => c.site);
  const qs = cs.map((c) => c.quarters.find((q) => q.key === now)).filter((q): q is Quarter => !!q);
  const yearly = cs.reduce((s, c) => s + c.basicAmount, 0);
  const invoiced = qs.filter((q) => q.invoice);
  const pushed = invoiced.filter((q) => isPushed(q.invoice!.einvoice)).length;
  const signed = qs.filter((q) => (q as QuarterWithDocs).docs?.signed).length;
  const outstanding = cs.reduce((s, c) => s + (c.outstanding ?? 0), 0);
  const label = qs[0]?.label ?? '';
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-summary>
      <Stat label="PO value" value={inr0(yearly)} hint={`${cs.length} POs a year · excl. GST`} />
      <Stat label={`Invoiced · ${qShort(label)}`} value={`${invoiced.length}/${qs.length}`} hint={`${inr0(invoiced.reduce((s, q) => s + (q.invoice!.total || 0), 0))} incl. GST`} tone={invoiced.length === qs.length ? 'green' : 'default'} />
      <Stat label="E-invoice (IRN)" value={`${pushed}/${invoiced.length}`} hint="pushed to the GST portal" tone={pushed === invoiced.length ? 'green' : 'amber'} />
      <Stat label="Signed WCC" value={`${signed}/${qs.length}`} hint="back from the client SPOC" tone={signed === qs.length ? 'green' : 'amber'} />
      <div className="col-span-2 grid lg:col-span-1"><Stat label="Unpaid" value={inr0(outstanding)} hint="balance due from JLL" tone={outstanding > 0 ? 'red' : 'green'} /></div>
    </div>
  );
}

// ---------------- purchase orders: one line per PO ----------------
function Spocs({ contacts, siteId }: { contacts: SiteContact[]; siteId: string }) {
  if (!contacts.length) return <Link to={`/sites/${siteId}`} className="inline-flex items-center gap-1 text-[13px] font-semibold text-amber-700 hover:underline">+ Add SPOC</Link>;
  return (
    <ul className="min-w-[170px] space-y-1.5">
      {contacts.slice(0, 3).map((p) => (
        <li key={p.id} className="leading-tight">
          <div className="text-[13.5px] font-semibold text-slate-800">{p.name}{p.role && <span className="ml-1.5 text-[11.5px] font-normal text-slate-500">{p.role}</span>}</div>
          <div className="flex flex-wrap gap-x-2.5 text-[12.5px]">
            {p.phone && <a href={`tel:${p.phone.replace(/\s+/g, '')}`} className="inline-flex items-center gap-1 tabular text-brand-700 hover:underline"><Phone className="h-3 w-3" />{p.phone}</a>}
            {p.email && <a href={`mailto:${p.email}`} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><Mail className="h-3 w-3" />{p.email}</a>}
          </div>
        </li>
      ))}
      {contacts.length > 3 && <li className="text-[12px] text-slate-500">+{contacts.length - 3} more</li>}
    </ul>
  );
}

function PoCell({ c, info, compact, pi }: { c: Contract; info?: SiteInfo; compact?: boolean; pi?: boolean }) {
  const toast = useToast();
  const po = poOf(c, info);
  if (!po.number && !po.doc) return <Link to={`/sites/${c.site!.id}`} className="text-[13px] font-semibold text-red-700 hover:underline">{po.verbal ? 'Verbal – no PO' : 'No PO'}</Link>;
  return (
    <div className="leading-tight">
      <div className="whitespace-nowrap text-[13px] font-semibold tabular tracking-[-0.01em] text-slate-900">{po.number}</div>
      {!compact && po.date && <div className="mt-0.5 text-[12px] text-slate-500">dated {formatDate(po.date)}</div>}
      {po.doc
        ? <button type="button" className="mt-1 inline-flex items-center gap-1 text-[12.5px] font-semibold text-brand-700 hover:underline" onClick={() => void openDoc(po.doc!.id).catch((e) => toast((e as Error).message, 'err'))}><FileText className="h-3.5 w-3.5" />View PO</button>
        : <Link to={`/sites/${c.site!.id}`} className="mt-1 inline-block text-[12.5px] font-semibold text-amber-700 hover:underline">+ Add PO PDF</Link>}
      {pi && c.piNumber && <a className="ml-3 whitespace-nowrap text-[12.5px] font-semibold text-brand-700 hover:underline" href={`${ZOHO}/salesorders/${c.id}`} target="_blank" rel="noreferrer">PI {c.piNumber.split('-').pop()} ↗</a>}
    </div>
  );
}

/** One quarter of a PO: the invoice (tap → Zoho) and whether its e-invoice went to the GST portal. */
function QuarterPill({ q, now }: { q: Quarter; now: string }) {
  const inv = q.invoice;
  const pushed = isPushed(inv?.einvoice);
  const paid = q.stage === 'paid';
  const future = q.key > now;
  const body = (
    <>
      <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">{qShort(q.label)}{q.key === now && <span className="h-1.5 w-1.5 rounded-full bg-brand-500" />}</div>
      {inv ? <>
        <div className="text-[13px] font-bold tabular text-slate-900">{inv.number.split('-').pop()}</div>
        <div className={cx('text-[10.5px] font-semibold', paid ? 'text-emerald-700' : pushed ? 'text-brand-700' : 'text-amber-700')}>{paid ? 'Paid' : pushed ? 'IRN ✓' : inv.status === 'draft' ? 'Draft' : 'No IRN'}</div>
      </> : <>
        <div className="text-[13px] font-semibold tabular text-slate-400">{inr0(q.amount)}</div>
        <div className="text-[10.5px] text-slate-400">{future ? 'Later' : 'To bill'}</div>
      </>}
    </>
  );
  const cls = cx('block w-[66px] rounded-[10px] px-2 py-1.5 text-left transition',
    inv ? (paid ? 'bg-emerald-50 ring-1 ring-emerald-200' : pushed ? 'bg-brand-50 ring-1 ring-brand-200' : 'bg-amber-50 ring-1 ring-amber-200') : 'bg-slate-50 ring-1 ring-black/[.05]',
    inv && 'hover:-translate-y-px hover:shadow-card');
  const title = inv ? `Invoice ${inv.number} · ${formatDate(inv.date)} · ${inr(inv.total)}${inv.einvoice ? ` · e-invoice ${inv.einvoice.label}${inv.einvoice.ack ? `, ack ${inv.einvoice.ack} on ${formatDate(inv.einvoice.ackDate)}` : ''}` : ' · e-invoice not pushed'}` : `${q.label} · ${inr(q.amount)} + GST · not invoiced`;
  return inv ? <a href={`${ZOHO}/invoices/${inv.id}`} target="_blank" rel="noreferrer" title={title} className={cls}>{body}</a> : <div title={title} className={cls}>{body}</div>;
}

function PoRegister({ data, sites }: { data: Overview; sites?: Map<string, SiteInfo> }) {
  const [query, setQuery] = useState('');
  const [city, setCity] = useState('All');
  const now = quarterOf().key;
  const today = todayISO();
  const all = data.contracts.filter((c) => c.site).sort((a, b) => (a.site!.city + a.site!.name).localeCompare(b.site!.city + b.site!.name));
  const cities = [...new Set(all.map((c) => c.site!.city))].sort();
  const rows = all.filter((c) => {
    if (city !== 'All' && c.site!.city !== city) return false;
    if (!query.trim()) return true;
    const info = sites?.get(c.site!.id);
    const hay = [c.site!.name, c.site!.city, c.piNumber, poOf(c, info).number, ...(info?.contacts ?? []).flatMap((p) => [p.name, p.phone, p.email ?? ''])].join(' ').toLowerCase();
    return query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
  });
  const sum = (f: (c: Contract) => number) => rows.reduce((s, c) => s + f(c), 0);

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Site', 'City', 'PO number', 'PO date', 'SPOC', 'SPOC phone', 'SPOC email', 'PO value / year (excl. GST)', 'Incl. GST', 'Per quarter', 'Zoho PI', 'From', 'To',
      ...[0, 1, 2, 3].flatMap((i) => [`Q${i + 1} invoice`, `Q${i + 1} e-invoice`]), 'Invoiced (incl. GST)', 'Unpaid'];
    const lines = rows.map((c) => {
      const info = sites?.get(c.site!.id); const po = poOf(c, info); const ps = info?.contacts ?? [];
      return [c.site!.name, c.site!.city, po.number, po.date ?? '', ps.map((p) => p.name).join('; '), ps.map((p) => p.phone).join('; '), ps.map((p) => p.email ?? '').filter(Boolean).join('; '),
        c.basicAmount, c.totalAmount, c.basicAmount / 4, c.piNumber, c.startDate, c.endDate,
        ...c.quarters.flatMap((q) => [q.invoice ? `${q.label}: ${q.invoice.number}` : q.label, q.invoice ? (isPushed(q.invoice.einvoice) ? `IRN ack ${q.invoice.einvoice!.ack}` : 'not pushed') : '']),
        c.invoiced ?? 0, c.outstanding ?? 0].map(esc).join(',');
    });
    const blob = new Blob(['﻿' + [head.map(esc).join(','), ...lines].join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `JLL purchase orders ${today}.csv`; a.click();
  };

  return (
    <div className="space-y-3" data-po-register>
      <div className="flex items-center gap-2">
        <SearchField value={query} onChange={setQuery} placeholder="Site, PO, SPOC or phone" className="min-w-0 flex-1 sm:max-w-[360px] sm:flex-none sm:basis-[360px]" />
        <Button className="ml-auto whitespace-nowrap" icon={<Download className="h-4 w-4" />} onClick={exportCsv}>Excel</Button>
      </div>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-0.5">
        {['All', ...cities].map((x) => <Chip key={x} active={city === x} onClick={() => setCity(x)} count={x === 'All' ? all.length : all.filter((c) => c.site!.city === x).length}>{x}</Chip>)}
      </div>
      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[1040px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-black/[.06] bg-slate-50/80 text-left text-[11.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">
              <th className="sticky left-0 z-10 bg-slate-50 px-4 py-3">Site</th>
              <th className="px-3 py-3">PO</th>
              <th className="px-3 py-3">SPOC</th>
              <th className="px-3 py-3 text-right">PO value</th>
              <th className="px-3 py-3">Quarterly invoices · e-invoice</th>
              <th className="px-4 py-3 text-right">Billed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const info = sites?.get(c.site!.id);
              const span = Math.max(1, +new Date(c.endDate) - +new Date(c.startDate));
              const elapsed = Math.max(0, Math.min(100, ((+new Date(today) - +new Date(c.startDate)) / span) * 100));
              const out = c.outstanding ?? 0;
              return (
                <tr key={c.id} className="border-b border-black/[.05] align-top transition-colors last:border-0 hover:bg-slate-50/60" data-po-row={c.site!.name}>
                  <td className="sticky left-0 z-10 bg-white px-4 py-3.5">
                    <Link to={`/sites/${c.site!.id}`} className="text-[15px] font-semibold text-slate-900 hover:underline">{c.site!.name}</Link>
                    <div className="text-[12.5px] text-slate-500">{c.site!.city}</div>
                    {c.manual && <div className="mt-1"><Badge tone="red">No PI in Zoho</Badge></div>}
                    {!c.manual && c.warning && <div className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-amber-700" title={c.warning}><AlertTriangle className="h-3 w-3" />PI text differs</div>}
                  </td>
                  <td className="px-3 py-3.5"><PoCell c={c} info={info} pi /></td>
                  <td className="px-3 py-3.5"><Spocs contacts={info?.contacts ?? []} siteId={c.site!.id} /></td>
                  <td className="px-3 py-3.5 text-right">
                    {c.basicAmount > 0 ? <>
                      <div className="whitespace-nowrap text-[15px] font-bold tabular text-slate-900">{inr0(c.basicAmount)}<span className="text-[12px] font-medium text-slate-500"> /yr</span></div>
                      <div className="whitespace-nowrap text-[12px] tabular text-slate-500">{inr0(c.totalAmount)} with GST</div>
                      <div className="whitespace-nowrap text-[12px] tabular text-slate-500">{inr0(c.basicAmount / 4)} a quarter</div>
                    </> : <span className="text-[12.5px] font-semibold text-amber-700">Value not in Zoho</span>}
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="w-[282px]">
                      <div className="flex gap-1.5">{c.quarters.map((q) => <QuarterPill key={q.key} q={q} now={now} />)}</div>
                      <div className="mt-2 flex items-center gap-2 text-[11.5px] tabular text-slate-500"><span className="whitespace-nowrap">{monthYear(c.startDate)}</span><div className="flex-1"><Bar value={elapsed} tone="brand" /></div><span className="whitespace-nowrap">{monthYear(c.endDate)}</span></div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <div className="text-[14px] font-semibold tabular text-slate-900">{inr0(c.invoiced ?? 0)}</div>
                    <div className={cx('whitespace-nowrap text-[12px] font-semibold tabular', out > 0 ? 'text-rose-600' : 'text-emerald-600')}>{out > 0 ? `${inr0(out)} unpaid` : (c.invoiced ?? 0) > 0 ? 'All paid' : '—'}</div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No PO matches.</td></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="border-t border-black/[.08] bg-slate-50/80 text-[13px] font-semibold">
                <td className="sticky left-0 z-10 bg-slate-50 px-4 py-3">{rows.length} POs</td>
                <td /><td />
                <td className="whitespace-nowrap px-3 py-3 text-right tabular"><div>{inr0(sum((c) => c.basicAmount))} /yr</div><div className="text-[12px] font-normal text-slate-500">{inr0(sum((c) => c.totalAmount))} with GST</div></td>
                <td />
                <td className="whitespace-nowrap px-4 py-3 text-right tabular"><div>{inr0(sum((c) => c.invoiced ?? 0))}</div><div className="text-[12px] text-rose-600">{inr0(sum((c) => c.outstanding ?? 0))} unpaid</div></td>
              </tr>
            </tfoot>
          )}
        </table>
      </Card>
      <p className="text-[12.5px] text-slate-500">Tap an invoice to open it in Zoho. <b className="text-brand-700">IRN ✓</b> = e-invoice pushed to the GST portal · <b className="text-amber-700">No IRN</b> = invoice made, e-invoice not yet pushed.</p>
    </div>
  );
}

// ---------------- actions on one site-quarter ----------------
interface Doc { id: string; file_name: string }
type QuarterWithDocs = Quarter & { from: string; to: string; lastInspected: string | null; wccNo: string | null; wccSentTo: string; docs: { report: Doc | null; wcc: Doc | null; signed: Doc | null } };

const toB64 = async (res: Response) => {
  const b = new Uint8Array(await res.arrayBuffer());
  let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(bin);
};
const authHeaders = (): HeadersInit => { const s = getSession(); return s ? { Authorization: `Bearer ${s.token}` } : {}; };
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

async function openDoc(id: string) {
  const r = await fetch(`/api/documents/${id}`, { headers: authHeaders() });
  if (!r.ok) throw new Error('Could not open the file');
  window.open(URL.createObjectURL(await r.blob()), '_blank');
}
async function upload(c: Contract, q: QuarterWithDocs, kind: string, file: Blob, name: string) {
  const fd = new FormData(); fd.append('kind', kind); fd.append('file', file, name);
  await api(`/billing/${c.id}/${q.key}/doc`, { method: 'POST', body: fd });
}

/** Builds the quarter's report and WCC on this device (same data as the site page) and keeps them with the site. */
async function makeDocs(c: Contract, q: QuarterWithDocs) {
  const building = c.site && await db.buildings.get(c.site.id);
  if (!building) throw new Error('Open the app online once so this site is on this device');
  const { doc, report, fileName } = await buildSiteReportPdf(building, { from: q.from, to: q.to });
  const { no } = await api<{ no: string }>(`/billing/${c.id}/${q.key}/wcc-number`, { method: 'POST' });
  const [logo, stamp, title, fonts] = await Promise.all([
    fetch('/brand/thinkhealth-logo.png').then(toB64).then((b) => `data:image/png;base64,${b}`),
    fetch('/api/billing/stamp', { headers: authHeaders() }).then(toB64).then((b) => `data:image/png;base64,${b}`),
    fetch('/fonts/CormorantGaramond-700.ttf').then(toB64),
    reportFonts(),
  ]);
  const names: Record<string, [string, string]> = { wheelchair: ['wheelchair', 'wheelchairs'], scoop_stretcher: ['scoop stretcher', 'scoop stretchers'], folding_stretcher: ['foldable stretcher', 'foldable stretchers'] };
  const parts = report.byType.filter((t) => t.inspected).map((t) => `${t.inspected} ${names[t.type]?.[t.inspected === 1 ? 0 : 1] ?? t.label}`);
  const equipment = parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  const last = report.dates[report.dates.length - 1] ?? q.lastInspected ?? todayISO();
  const wcc = wccPdf({
    no, issued: longDate(todayISO()), site: building.name, city: building.city, address: building.address ?? building.city, client: c.customer,
    month: inspectionMonths(report.dates), total: report.inspected, equipment, po: c.poNumber && c.poNumber !== 'Verbal' ? c.poNumber : '',
    invoice: q.invoice?.number ?? '', by: report.doneBy.join(', ') || 'Sumit Shah, Ashish Dalal', date: longDate(last),
  }, { logo, stamp, title, fonts });
  await upload(c, q, 'site_report', doc.output('blob'), fileName);
  await upload(c, q, 'wcc', wcc.output('blob'), `${building.city} - ${building.name} - Work Completion Certificate.pdf`);
}

export function QuarterActions({ c, q, mail, onDone }: { c: Contract; q: QuarterWithDocs; mail: boolean; onDone: () => void }) {
  const dialogs = useDialogs();
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [planning, setPlanning] = useState(false);
  // The site's planned visit in this quarter (from the Schedule), and the building for the planner.
  const site = useLiveQuery(async () => {
    if (!c.site) return null;
    const [building, visits] = await Promise.all([db.buildings.get(c.site.id), db.visits.where('buildingId').equals(c.site.id).toArray()]);
    return { building, visit: visits.filter((v) => v.status === 'planned' && v.date >= q.from && v.date <= q.to).sort((a, b) => a.date.localeCompare(b.date))[0] ?? nextVisit(visits, c.site.id) };
  }, [c.site?.id, q.from, q.to]);
  const today = todayISO();
  const canPlan = !q.invoice && !(q.unitsTotal > 0 && q.unitsInspected >= q.unitsTotal) && q.to >= today;
  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label);
    try { await fn(); if (ok) toast(ok); onDone(); } catch (e) { toast((e as Error).message, 'err'); } finally { setBusy(''); }
  };
  const inspected = q.unitsTotal > 0 && q.unitsInspected >= q.unitsTotal;
  const spocEmails = async () => {
    const b = c.site && await db.buildings.get(c.site.id);
    return (b?.contacts ?? []).map((x) => x.email).filter(Boolean).join(', ');
  };
  const send = async () => {
    const to = await dialogs.prompt(mail ? 'Send the WCC and report to (client SPOC email):' : 'Who did you send the WCC to? (email or name)', { initial: await spocEmails(), confirmLabel: mail ? 'Send' : 'Mark as sent' });
    if (!to) return;
    if (mail) return run('send', () => api(`/billing/${c.id}/${q.key}/sent`, { method: 'POST', json: { email: true, to, cc: 'thinkhealthcareandsafety@gmail.com' } }), 'WCC sent to the SPOC');
    return run('send', () => api(`/billing/${c.id}/${q.key}/sent`, { method: 'POST', json: { to } }), 'Marked as sent');
  };
  const pickSigned = () => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'application/pdf,image/*';
    input.onchange = () => { const f = input.files?.[0]; if (f) void run('signed', () => upload(c, q, 'wcc_signed', f, f.name), 'Signed WCC saved'); };
    input.click();
  };
  const invoice = async () => {
    const ok = await dialogs.confirm(<>Create a <b>draft</b> invoice in Zoho Books for {c.site?.name} {q.label}: ₹{q.amount.toLocaleString('en-IN')} + GST, PO {c.poNumber || '—'}, with the PO, signed WCC and report attached?</>, { confirmLabel: 'Create draft invoice' });
    if (!ok) return;
    return run('invoice', async () => {
      const r = await api<{ number: string; attached?: string[]; failed?: string[] }>(`/billing/${c.id}/${q.key}/invoice`, { method: 'POST', json: { inspectionDate: q.lastInspected ?? todayISO() } });
      if (r.failed?.length) toast(`Invoice ${r.number} created; not attached: ${r.failed.join('; ')}`, 'err');
    }, 'Draft invoice created in Zoho');
  };
  const btn = (label: string, onClick: () => void, primary = false) => (
    <Button size="sm" variant={primary ? 'primary' : 'secondary'} onClick={onClick} disabled={!!busy} className="w-full">{busy && label.startsWith(busy) ? '…' : label}</Button>
  );
  const docs = [q.docs.report && ['Report', q.docs.report], q.docs.wcc && ['WCC', q.docs.wcc], q.docs.signed && ['Signed WCC', q.docs.signed]].filter(Boolean) as [string, Doc][];
  return (
    <div className="mt-2 space-y-1.5">
      {(docs.length > 0 || q.invoice) && <Button size="sm" variant="secondary" className="w-full" disabled={!!busy} onClick={() => void run('All', async () => {
        const r = await fetch(`/api/billing/${c.id}/${q.key}/bundle`, { headers: authHeaders() });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Could not put the documents together');
        window.open(URL.createObjectURL(await r.blob()), '_blank');
      })} data-bundle>{busy === 'All' ? 'Putting together…' : 'All documents (one PDF)'}</Button>}
      {docs.length > 0 && <div className="flex flex-wrap gap-x-3 text-xs">{docs.map(([l, d]) => <button key={l} className="font-semibold text-brand-700 hover:underline" onClick={() => openDoc(d.id).catch((e) => toast(e.message, 'err'))}>{l}</button>)}</div>}
      {site?.visit && site.visit.date >= q.from && site.visit.date <= q.to && <div className="text-xs text-slate-600">Visit {formatDate(site.visit.date)}{site.visit.inspector ? ` · ${site.visit.inspector}` : ''}</div>}
      {canPlan && site?.building && btn(site.visit && site.visit.date >= q.from && site.visit.date <= q.to ? 'Change visit' : 'Plan visit', () => setPlanning(true), q.stage === 'due' && q.from <= today)}
      {planning && site?.building && <ScheduleSheet open onClose={() => setPlanning(false)} building={site.building} visit={site.visit} left={Math.max(0, q.unitsTotal - q.unitsInspected)} onSaved={() => { setPlanning(false); onDone(); }} />}
      {inspected && !q.invoice && !q.docs.signed && btn(q.docs.wcc ? 'Remake report & WCC' : 'Make report & WCC', () => void run('Make', () => makeDocs(c, q), 'Report and WCC ready'), !q.docs.wcc)}
      {q.stage === 'report_ready' && btn(mail ? 'Send WCC to SPOC' : 'Mark WCC sent', () => void send(), true)}
      {q.docs.wcc && !q.docs.signed && (q.stage === 'wcc_sent' || !!q.invoice) && btn('Upload signed WCC', pickSigned, q.stage === 'wcc_sent')}
      {q.stage === 'wcc_sent' && q.alert && mail && btn('Remind SPOC', () => void send())}
      {q.stage === 'wcc_signed' && btn('Create draft invoice in Zoho', () => void invoice(), true)}
      {q.invoice && q.stage === 'invoice_drafted' && <a className="block text-xs font-semibold text-brand-700 hover:underline" target="_blank" rel="noreferrer"
        href={`https://books.zoho.in/app/60016330017#/invoices/${q.invoice.id}`}>Open invoice in Zoho →</a>}
    </div>
  );
}

// ---------------- tracker: every site × every step for one quarter ----------------
type StepState = 'done' | 'todo' | 'late' | 'na';
interface StepCell { state: StepState; label?: string; onClick?: () => void; title?: string }

function Cell({ c }: { c: StepCell }) {
  const base = 'inline-grid h-8 min-w-8 place-items-center whitespace-nowrap rounded-full px-2 text-[12px] font-bold tabular transition';
  if (c.state === 'done') return <button type="button" title={c.title} onClick={c.onClick} disabled={!c.onClick}
    className={cx(base, 'bg-emerald-100 text-emerald-700', c.onClick && 'hover:bg-emerald-200 hover:ring-2 hover:ring-emerald-300')}>{c.label ?? '✓'}</button>;
  if (c.state === 'late') return <button type="button" title={c.title} onClick={c.onClick} disabled={!c.onClick} className={cx(base, 'bg-red-100 text-red-700 hover:bg-red-200')}>{c.label ?? '!'}</button>;
  if (c.state === 'na') return <span className="mx-auto block text-center text-slate-300">–</span>;
  return c.onClick
    ? <button type="button" title={c.title} onClick={c.onClick} className={cx(base, 'border border-dashed border-brand-400 bg-white text-brand-700 hover:bg-brand-50')}>{c.label ?? '+'}</button>
    : <span title={c.title} className={cx(base, c.label ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-400')}>{c.label ?? '·'}</span>;
}

const STEP_HEAD = ['Visit', 'Inspected', 'Report', 'WCC', 'Sent', 'Signed', 'Invoice', 'IRN', 'Submitted', 'Paid'];

export function Tracker({ data, mail, sites, onDone }: { data: Overview; mail: boolean; sites?: Map<string, SiteInfo>; onDone: () => void }) {
  const toast = useToast();
  const dialogs = useDialogs();
  const keys = [...new Set(data.contracts.flatMap((c) => c.quarters.map((q) => q.key)))].sort();
  const now = quarterOf().key;
  const [qk, setQk] = useState(keys.includes(now) ? now : keys[0]);
  const [busy, setBusy] = useState('');
  const visits = useLiveQuery(() => db.visits.toArray(), []) ?? [];
  const today = todayISO();
  const run = async (id: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(id); try { await fn(); if (ok) toast(ok); onDone(); } catch (e) { toast((e as Error).message, 'err'); } finally { setBusy(''); }
  };
  const pick = (c: Contract, q: QuarterWithDocs) => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'application/pdf,image/*';
    input.onchange = () => { const f = input.files?.[0]; if (f) void run(c.id, () => upload(c, q, 'wcc_signed', f, f.name), `Signed WCC saved for ${c.site?.name}`); };
    input.click();
  };
  const bundle = (c: Contract, q: QuarterWithDocs) => run(c.id, async () => {
    const r = await fetch(`/api/billing/${c.id}/${q.key}/bundle`, { headers: authHeaders() });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Could not put the documents together');
    window.open(URL.createObjectURL(await r.blob()), '_blank');
  });

  const rows = data.contracts.filter((c) => c.site).map((c) => ({ c, q: c.quarters.find((x) => x.key === qk) as QuarterWithDocs | undefined }))
    .filter((r): r is { c: Contract; q: QuarterWithDocs } => !!r.q)
    .sort((a, b) => (a.c.site!.city + a.c.site!.name).localeCompare(b.c.site!.city + b.c.site!.name));

  const cells = (c: Contract, q: QuarterWithDocs): StepCell[] => {
    const v = visits.filter((x) => x.buildingId === c.site!.id && x.status === 'planned' && x.date >= q.from && x.date <= q.to).sort((a, b) => a.date.localeCompare(b.date))[0];
    const inspected = q.unitsTotal > 0 && q.unitsInspected >= q.unitsTotal;
    const inv = q.invoice;
    const sent = !!q.wccSentOn || !!q.docs.signed;
    const submitted = q.stage === 'invoice_submitted' || q.stage === 'paid';
    const e = inv?.einvoice;
    return [
      inspected || q.unitsInspected > 0 ? { state: 'done', label: '✓', title: 'Visited' }
        : v ? { state: 'done', label: shortDate(v.date), title: `Visit planned ${formatDate(v.date)}` }
          : { state: q.to < today ? 'late' : 'todo', title: 'No visit planned' },
      inspected ? { state: 'done', title: `${q.unitsInspected}/${q.unitsTotal} units` } : q.unitsInspected ? { state: 'todo', label: `${q.unitsInspected}/${q.unitsTotal}` } : { state: 'todo' },
      q.docs.report ? { state: 'done', title: 'Open the report', onClick: () => void openDoc(q.docs.report!.id) } : inspected && !q.docs.signed ? { state: 'todo', label: 'Make', title: 'Make report & WCC', onClick: () => void run(c.id, () => makeDocs(c, q), 'Report and WCC ready') } : { state: 'todo' },
      q.docs.wcc ? { state: 'done', label: q.wccNo?.split('/').pop() ?? '✓', title: `Open WCC ${q.wccNo ?? ''}`, onClick: () => void openDoc(q.docs.wcc!.id) } : { state: 'todo' },
      sent ? { state: 'done', label: q.wccSentOn ? shortDate(q.wccSentOn) : '✓', title: q.wccSentTo ? `Sent to ${q.wccSentTo}` : 'Sent' }
        : q.docs.wcc ? { state: 'todo', label: mail ? 'Send' : 'Mark', title: mail ? 'Email the WCC to the SPOC' : 'Mark as sent', onClick: async () => {
          const spoc = (sites?.get(c.site!.id)?.contacts ?? []).map((x) => x.email).filter(Boolean).join(', ');
          const to = await dialogs.prompt(mail ? `Email the WCC for ${c.site!.name} to (SPOC email):` : 'Sent to (email or name):', { initial: spoc, confirmLabel: mail ? 'Send' : 'Mark as sent' });
          if (to) void run(c.id, () => api(`/billing/${c.id}/${q.key}/sent`, { method: 'POST', json: mail ? { email: true, to, cc: 'thinkhealthcareandsafety@gmail.com' } : { to } }), mail ? 'WCC emailed' : 'Marked as sent');
        } } : { state: 'todo' },
      q.docs.signed ? { state: 'done', label: q.wccSignedOn ? shortDate(q.wccSignedOn) : '✓', title: 'Open the signed WCC', onClick: () => void openDoc(q.docs.signed!.id) }
        : q.docs.wcc ? { state: q.alert?.level === 'late' && q.stage === 'wcc_sent' ? 'late' : 'todo', label: 'Upload', title: 'Upload the signed WCC the client sent back', onClick: () => pick(c, q) } : { state: 'todo' },
      inv ? { state: 'done', label: inv.number.split('-').pop(), title: `Invoice ${inv.number} · ${formatDate(inv.date)} · ${inr(inv.total)} – open in Zoho`, onClick: () => window.open(`${ZOHO}/invoices/${inv.id}`, '_blank') }
        : q.docs.signed && !c.manual ? { state: 'todo', label: 'Create', title: 'Create the draft invoice in Zoho', onClick: async () => {
          if (await dialogs.confirm(<>Create a <b>draft</b> invoice in Zoho for {c.site!.name}, {q.label}: ₹{q.amount.toLocaleString('en-IN')} + GST?</>, { confirmLabel: 'Create draft invoice' }))
            void run(c.id, () => api(`/billing/${c.id}/${q.key}/invoice`, { method: 'POST', json: { inspectionDate: q.lastInspected ?? today } }), 'Draft invoice created in Zoho');
        } } : { state: 'todo', title: c.manual ? 'Accounts must raise the PI in Zoho first' : undefined },
      isPushed(e) ? { state: 'done', label: 'IRN', title: `E-invoice pushed · ack ${e!.ack}${e!.ackDate ? ` on ${formatDate(e!.ackDate)}` : ''} – open in Zoho`, onClick: () => window.open(`${ZOHO}/invoices/${inv!.id}`, '_blank') }
        : inv ? { state: 'todo', label: inv.status === 'draft' ? 'Draft' : 'Push', title: inv.status === 'draft' ? 'Invoice is a draft – approve it, then push the e-invoice' : 'Push the e-invoice from Zoho / the Invoice Converter', onClick: () => window.open(`${ZOHO}/invoices/${inv.id}`, '_blank') }
          : { state: 'todo' },
      submitted ? { state: 'done' } : inv ? { state: q.alert?.level === 'late' ? 'late' : 'todo', label: q.alert?.text.match(/\d+/)?.[0] ? `${q.alert.text.match(/\d+/)![0]}d` : undefined, title: q.alert?.text } : { state: 'todo' },
      q.stage === 'paid' ? { state: 'done' } : inv && inv.balance > 0 ? { state: 'todo', label: '₹', title: `${inr(inv.balance)} unpaid` } : { state: 'todo' },
    ];
  };

  const summary = STEP_HEAD.map((_, i) => rows.filter((r) => cells(r.c, r.q)[i].state === 'done').length);
  return (
    <div className="space-y-3" data-tracker>
      <div className="flex gap-2 overflow-x-auto pb-0.5">
        {keys.map((k) => { const q = data.contracts.flatMap((c) => c.quarters).find((x) => x.key === k)!; return <Chip key={k} active={qk === k} onClick={() => setQk(k)}>{q.label}{k === now ? ' · now' : ''}</Chip>; })}
      </div>
      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[1120px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-black/[.06] bg-slate-50/80 text-left text-[11.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">
              <th className="sticky left-0 z-10 bg-slate-50 px-4 py-3">Site · SPOC</th>
              <th className="px-3 py-3">PO · value</th>
              {STEP_HEAD.map((h, i) => <th key={h} title={h === 'IRN' ? 'E-invoice pushed to the GST portal' : h === 'Signed' ? 'Signed WCC back from the client' : undefined} className="px-1 py-3 text-center">{h}<div className={cx('mt-0.5 text-[11px] font-semibold normal-case tabular', summary[i] === rows.length ? 'text-emerald-600' : 'text-slate-400')}>{summary[i]}/{rows.length}</div></th>)}
              <th className="px-3 py-3">Open</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ c, q }) => {
              const info = sites?.get(c.site!.id);
              const spoc = info?.contacts[0];
              return (
                <tr key={c.id} className={cx('border-b border-black/[.05] transition-colors last:border-0 hover:bg-slate-50/60', busy === c.id && 'opacity-50')} data-row={c.site!.name}>
                  <td className="sticky left-0 z-10 bg-white px-4 py-3">
                    <Link to={`/sites/${c.site!.id}`} className="font-semibold text-slate-900 hover:underline">{c.site!.name}</Link>
                    <span className="ml-1.5 text-[12px] text-slate-500">{c.site!.city}</span>
                    {c.manual && <span className="ml-1.5"><Badge tone="red">No PI</Badge></span>}
                    {spoc
                      ? <>{info!.contacts.slice(0, 2).map((p) => (
                          <div key={p.id} className="mt-0.5 whitespace-nowrap text-[12.5px] leading-tight"><span className="text-slate-700">{p.name}</span>{p.phone && <a href={`tel:${p.phone.replace(/\s+/g, '')}`} className="ml-1.5 inline-flex items-center gap-0.5 tabular font-semibold text-brand-700 hover:underline"><Phone className="h-3 w-3" />{p.phone}</a>}</div>
                        ))}{info!.contacts.length > 2 && <div className="text-[11.5px] text-slate-400">+{info!.contacts.length - 2} more</div>}</>
                      : <Link to={`/sites/${c.site!.id}`} className="mt-0.5 block text-[12.5px] font-semibold text-amber-700 hover:underline">+ Add SPOC</Link>}
                  </td>
                  <td className="px-3 py-3">
                    <PoCell c={c} info={info} compact />
                    <div className="mt-0.5 whitespace-nowrap text-[12px] tabular text-slate-500">{c.basicAmount > 0 ? <>{inr0(c.basicAmount)}/yr · <b className="font-semibold text-slate-700">{inr0(q.amount)}</b> this qtr</> : 'Value not in Zoho'}</div>
                  </td>
                  {cells(c, q).map((cell, i) => <td key={i} className="px-1 py-3 text-center"><Cell c={cell} /></td>)}
                  <td className="px-3 py-3">
                    <div className="flex flex-col gap-0.5 whitespace-nowrap text-[12.5px] font-semibold">
                      {c.piNumber && <a className="text-brand-700 hover:underline" href={`${ZOHO}/salesorders/${c.id}`} target="_blank" rel="noreferrer">PI {c.piNumber.split('-').pop()} ↗</a>}
                      {q.invoice && <a className="text-brand-700 hover:underline" href={`${ZOHO}/invoices/${q.invoice.id}`} target="_blank" rel="noreferrer">Inv {q.invoice.number.split('-').pop()} ↗</a>}
                      {(q.invoice || q.docs.wcc) && <button type="button" className="text-left text-brand-700 hover:underline" onClick={() => void bundle(c, q)}>One PDF</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-slate-500">
        <span><span className="mr-1 inline-block h-3 w-3 rounded-full bg-emerald-200 align-middle" />Done – tap to open</span>
        <span><span className="mr-1 inline-block h-3 w-3 rounded-full border border-dashed border-brand-400 align-middle" />Next step – tap to do it</span>
        <span><span className="mr-1 inline-block h-3 w-3 rounded-full bg-red-200 align-middle" />Late</span>
        <span>Numbers: WCC no. · signed date · invoice no. · days left to submit · <b>IRN</b> = e-invoice pushed</span>
      </div>
    </div>
  );
}
