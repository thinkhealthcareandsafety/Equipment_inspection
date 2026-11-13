/**
 * Two things Sumit asked for on 13 Nov 2026:
 *  - RedoSheet: cancel a signed inspection made by mistake (wrong unit, wrong answers), PIN first, and inspect again.
 *  - AddUnitSheet: add a unit the inventory sheet did not have.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { RotateCcw, Plus } from 'lucide-react';
import { EQUIPMENT_LABELS, formatDate, type Asset, type Building, type EquipmentType, type Floor, type Inspection } from '@think/shared';
import { db } from '../lib/db.ts';
import { useUser } from '../lib/hooks.ts';
import { createAsset, createInspection, nextAssetTag, voidInspection } from '../lib/store.ts';
import { Button, cx, EquipmentAvatar, Field, haptic, Sheet, useToast } from './ui.tsx';
import { Suggestions } from './Pickers.tsx';
import { UnitPlace } from './FloorTools.tsx';

const REASONS = ['Inspected the wrong unit', 'Wrong answers entered', 'Repaired, inspecting again'];

export function RedoSheet({ open, onClose, insp, asset }: { open: boolean; onClose: () => void; insp: Inspection; asset: Asset }) {
  const toast = useToast();
  const user = useUser();
  const nav = useNavigate();
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'cancel' | 'redo' | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setReason(''); setPin(''); setError(''); setBusy(null); } }, [open]);

  const ready = reason.trim().length >= 3 && pin.trim().length >= 4;
  const run = async (again: boolean) => {
    if (!ready) return;
    setBusy(again ? 'redo' : 'cancel'); setError('');
    try {
      await voidInspection(insp, reason, pin);
      if (again) {
        const fresh = await db.assets.get(asset.id);
        const id = await createInspection(fresh ?? asset, user);
        toast(`${asset.assetTag}: the ${formatDate(insp.header.inspectionDate)} inspection is cancelled. Inspect it again now.`);
        onClose(); nav(`/inspections/${id}`);
      } else {
        toast(`${asset.assetTag}: the ${formatDate(insp.header.inspectionDate)} inspection is cancelled`);
        onClose();
      }
    } catch (e) {
      setError((e as Error).message); haptic(30);
    } finally { setBusy(null); }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Redo this inspection"
      footer={<>
        <Button variant="ghost" className="text-rose-600" disabled={!ready || !!busy} onClick={() => run(false)}>{busy === 'cancel' ? 'Cancelling…' : 'Only cancel it'}</Button>
        <Button variant="primary" className="flex-1" icon={<RotateCcw className="h-4 w-4" />} disabled={!ready || !!busy} onClick={() => run(true)}>{busy === 'redo' ? 'Cancelling…' : 'Redo now'}</Button>
      </>}>
      <div className="-mt-1 mb-4 rounded-[14px] bg-amber-500/[.1] px-4 py-3 text-[15px] leading-snug text-amber-950">
        <b>{asset.assetTag}</b> · inspected {formatDate(insp.header.inspectionDate)}{insp.header.technician ? ` by ${insp.header.technician}` : ''}.
        This inspection and its certificate are cancelled, and the unit goes back to <b>to inspect</b>. The record stays in the audit trail.
      </div>
      <div className="space-y-4">
        <Field label="Why" group>
          <div className="mb-2 flex flex-wrap gap-2" data-redo-reasons>
            {REASONS.map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
                className={cx('h-9 rounded-full px-3.5 text-[14px] font-semibold ring-1 ring-inset transition active:scale-95', reason === r ? 'bg-ink-950 text-white ring-ink-950' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300')}>{r}</button>
            ))}
          </div>
          <input className="input" value={REASONS.includes(reason) ? '' : reason} onChange={(e) => setReason(e.target.value)} placeholder="Or type the reason" aria-label="Reason" maxLength={200} />
        </Field>
        <Field label="Your PIN" hint="The same code you use to open the app." error={error || undefined}>
          <input className={cx('input max-w-[200px] text-center text-[22px] tracking-[0.5em]', error && 'input-error')} type="password" inputMode="numeric" autoComplete="off"
            maxLength={12} value={pin} onChange={(e) => { setPin(e.target.value.replace(/\s/g, '')); setError(''); }} aria-label="PIN"
            onKeyDown={(e) => { if (e.key === 'Enter') run(true); }} />
        </Field>
      </div>
    </Sheet>
  );
}

const TYPES: EquipmentType[] = ['wheelchair', 'scoop_stretcher', 'folding_stretcher'];

export function AddUnitSheet({ open, onClose, site, clientCode, assets, floors }: {
  open: boolean; onClose: () => void; site: Building; clientCode?: string; assets: Asset[]; floors: Floor[];
}) {
  const toast = useToast();
  const nav = useNavigate();
  const [type, setType] = useState<EquipmentType>('wheelchair');
  const [tag, setTag] = useState('');
  const [tagEdited, setTagEdited] = useState(false);
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [serial, setSerial] = useState('');
  const [floorId, setFloorId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const suggested = useMemo(() => nextAssetTag(assets, type, site.code, clientCode), [assets, type, site.code, clientCode]);
  useEffect(() => { if (open) { setType('wheelchair'); setTagEdited(false); setMake(''); setModel(''); setSerial(''); setFloorId(null); setError(''); } }, [open]);
  useEffect(() => { if (!tagEdited) setTag(suggested); }, [suggested, tagEdited]);
  const makes = useMemo(() => [...new Set(assets.filter((a) => a.equipmentType === type && a.manufacturer).map((a) => a.manufacturer!))].slice(0, 4), [assets, type]);

  const save = async () => {
    setBusy(true); setError('');
    try {
      const id = await createAsset({ buildingId: site.id, clientId: site.clientId, equipmentType: type, assetTag: tag, manufacturer: make, model, serialNumber: serial, floorId });
      toast(`${tag.trim().toUpperCase()} added to ${site.name}`);
      onClose(); nav(`/assets/${id}`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Add a unit" wide
      footer={<Button variant="primary" className="flex-1" icon={<Plus className="h-5 w-5" />} disabled={busy || !tag.trim()} onClick={save}>{busy ? 'Adding…' : `Add ${tag.trim().toUpperCase() || 'unit'}`}</Button>}>
      <div className="-mt-1 mb-4 text-[15px] text-slate-500">{site.name} · {site.city} · now {assets.length} units</div>
      <div className="space-y-4">
        <Field label="What is it" group>
          <div className="grid grid-cols-3 gap-2" data-unit-types>
            {TYPES.map((t) => (
              <button key={t} type="button" onClick={() => setType(t)} aria-pressed={type === t}
                className={cx('flex flex-col items-center gap-1.5 rounded-[16px] p-2.5 text-center ring-1 ring-inset transition active:scale-[.98]', type === t ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-white ring-slate-200 hover:ring-slate-300')}>
                <EquipmentAvatar type={t} size={52} />
                <span className="text-[13.5px] font-semibold leading-tight">{EQUIPMENT_LABELS[t]}</span>
              </button>
            ))}
          </div>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Asset ID" hint="Next free number, filled in for you." error={error || undefined}>
            <input className={cx('input font-semibold tracking-[0.01em]', error && 'input-error')} value={tag} onChange={(e) => { setTag(e.target.value.toUpperCase()); setTagEdited(true); setError(''); }} autoComplete="off" aria-label="Asset ID" />
          </Field>
          <Field label="Make (optional)">
            <input className="input" value={make} onChange={(e) => setMake(e.target.value)} placeholder="e.g. Karma, Arrex" aria-label="Make" />
            <Suggestions items={makes.filter((m) => m !== make)} onPick={setMake} />
          </Field>
          <Field label="Model (optional)"><input className="input" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model" /></Field>
          <Field label="Serial number (optional)"><input className="input" value={serial} onChange={(e) => setSerial(e.target.value)} aria-label="Serial number" /></Field>
        </div>
        <div className="rounded-[16px] bg-slate-500/[.05] p-3.5">
          <UnitPlace site={{ id: site.id, clientId: site.clientId }} floors={floors} floorId={floorId} onPick={(f) => setFloorId(f.id)} />
        </div>
      </div>
    </Sheet>
  );
}
