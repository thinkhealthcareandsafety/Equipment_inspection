/**
 * Billing (Sumit, 1 Dec 2026): every client contract (a Zoho Books PI) with its four quarterly instalments and where
 * each stands: Due → Scheduled → Inspected → Report ready → WCC sent → WCC signed → Invoice drafted → Invoice
 * submitted → Paid. Read from /api/billing; "Refresh from Zoho" re-reads the PIs and invoices.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, RefreshCw, Receipt } from 'lucide-react';
import { formatDate, inspectionMonths, quarterOf, todayISO, type Stage } from '@think/shared';
import { api, getSession } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { buildSiteReportPdf, reportFonts } from '../lib/siteReportDownload.ts';
import { wccPdf } from '../lib/wccPdf.ts';
import { useDialogs } from '../components/Dialogs.tsx';
import { nextVisit, ScheduleSheet } from '../components/Plan.tsx';
import { useLiveQuery } from 'dexie-react-hooks';
import { Badge, Button, Card, Chip, cx, Empty, PageHeader, useToast } from '../components/ui.tsx';

interface Quarter {
  key: string; label: string; amount: number; stage: Stage; stageLabel: string; next: string;
  alert: { level: 'ok' | 'warn' | 'late'; text: string } | null; unitsInspected: number; unitsTotal: number;
  invoice: { id: string; number: string; date: string; status: string; total: number; balance: number } | null; invoiceMismatch: string | null;
}
interface Contract {
  id: string; piNumber: string; customer: string; site: { id: string; name: string; city: string } | null; locationName: string; city: string;
  poNumber: string; startDate: string; endDate: string; basicAmount: number; totalAmount: number; quarters: Quarter[]; warning: string;
}
interface Overview { synced: { value: { contracts: number; matched: number; unmatched: string[] }; at: string } | null; contracts: Contract[] }

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const TONE: Record<Stage, 'slate' | 'blue' | 'violet' | 'amber' | 'brand' | 'green'> = {
  due: 'slate', scheduled: 'blue', inspected: 'violet', report_ready: 'violet', wcc_sent: 'amber', wcc_signed: 'brand',
  invoice_drafted: 'amber', invoice_submitted: 'blue', paid: 'green',
};
type Filter = 'action' | 'this' | 'all';

export function Billing() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('this');
  const [mail, setMail] = useState(false);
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
  const counts = useMemo(() => {
    const qs = (data?.contracts ?? []).flatMap((c) => c.quarters.filter((q) => q.key === now));
    return { toBill: qs.filter((q) => !q.invoice).reduce((s, q) => s + q.amount, 0), billed: qs.filter((q) => q.invoice).length, total: qs.length };
  }, [data, now]);

  return (
    <div className="space-y-4">
      <PageHeader title="Billing" subtitle={data?.synced ? `Zoho read ${formatDate(data.synced.at.slice(0, 10))} · ${data.synced.value.contracts} contracts` : 'Contracts and quarterly invoices from Zoho Books'}
        actions={<Button icon={<RefreshCw className={cx('h-4 w-4', busy && 'animate-spin')} />} onClick={refresh} disabled={busy}>{busy ? 'Reading Zoho…' : 'Refresh from Zoho'}</Button>} />
      {error && <Card className="p-4 text-red-700">{error}</Card>}
      {data && data.contracts.length === 0 && (
        <Empty icon={<Receipt className="h-6 w-6" />} title="No contracts yet" action={<Button variant="primary" onClick={refresh} disabled={busy}>Read contracts from Zoho</Button>}>
          Contracts come from the PIs in Zoho Books for equipment inspection.
        </Empty>
      )}
      {data && data.contracts.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Card className="p-4"><div className="text-2xl font-bold">{counts.billed}/{counts.total}</div><div className="text-sm text-slate-500">sites invoiced this quarter</div></Card>
            <Card className="p-4"><div className="text-2xl font-bold">{inr(counts.toBill)}</div><div className="text-sm text-slate-500">still to invoice this quarter (excl. GST)</div></Card>
          </div>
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
                    <div className="text-sm text-slate-500">{c.piNumber} · PO {c.poNumber || '—'} · {formatDate(c.startDate)} – {formatDate(c.endDate)}</div>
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
                      {q.invoice && <div className="text-xs text-slate-500">Invoice {q.invoice.number}</div>}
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
