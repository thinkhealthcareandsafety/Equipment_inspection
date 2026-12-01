/**
 * Billing (Sumit, 1 Dec 2026): every client contract (a Zoho Books PI) with its four quarterly instalments and where
 * each stands: Due → Scheduled → Inspected → Report ready → WCC sent → WCC signed → Invoice drafted → Invoice
 * submitted → Paid. Read from /api/billing; "Refresh from Zoho" re-reads the PIs and invoices.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, RefreshCw, Receipt } from 'lucide-react';
import { formatDate, quarterOf, type Stage } from '@think/shared';
import { api } from '../lib/api.ts';
import { Badge, Button, Card, Chip, cx, Empty, PageHeader } from '../components/ui.tsx';

interface Quarter {
  key: string; label: string; amount: number; stage: Stage; stageLabel: string; next: string;
  alert: { level: 'ok' | 'warn' | 'late'; text: string } | null; unitsInspected: number; unitsTotal: number;
  invoice: { number: string; date: string; status: string; total: number; balance: number } | null; invoiceMismatch: string | null;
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
  const load = () => api<Overview>('/billing').then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);

  const refresh = async () => {
    setBusy(true); setError('');
    try { await api('/billing/sync', { method: 'POST' }); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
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
