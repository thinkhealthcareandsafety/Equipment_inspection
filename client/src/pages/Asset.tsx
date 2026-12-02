import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, CircleCheck, Mic, RotateCcw, ClipboardCheck, Database, Factory, FileText, Pencil, ShieldAlert, TriangleAlert } from 'lucide-react';
import {
  DATA_FLAG_LABELS, EQUIPMENT_LABELS, formatDate, quarterLock, quarterName, quarterOf, todayISO, type Asset, type DataFlag,
} from '@think/shared';
import { rememberUnit } from '../lib/search.ts';
import { db } from '../lib/db.ts';
import { can, useUser } from '../lib/hooks.ts';
import { createInspection, updateAsset } from '../lib/store.ts';
import { downloadInspectionPack } from '../lib/exportPack.ts';
import { AssetStatusBadge, Badge, Button, Card, Empty, EquipmentAvatar, Field, InspectionStatusBadge, PageHeader, QuarterBadge, Sheet, useToast } from '../components/ui.tsx';
import { DateField, Select, Suggestions } from '../components/Pickers.tsx';
import { Skeleton } from './Dashboard.tsx';
import { floorLabel, type Floor } from '@think/shared';
import { UnitPlace } from '../components/FloorTools.tsx';
import { RedoSheet } from '../components/UnitTools.tsx';
import { useDialogs } from '../components/Dialogs.tsx';
import { productPhotoFor, uploadProductPhoto, useProductPhotos } from '../lib/products.ts';
import { productKeys, productLabel } from '@think/shared';
import { Camera } from 'lucide-react';

export function AssetPage() {
  const { assetId = '' } = useParams();
  const user = useUser();
  const nav = useNavigate();
  const toast = useToast();
  const dialogs = useDialogs();
  const [edit, setEdit] = useState(false);
  useEffect(() => { if (assetId) rememberUnit(assetId); }, [assetId]);
  const [redo, setRedo] = useState(false);
  const data = useLiveQuery(async () => {
    const asset = await db.assets.get(assetId);
    if (!asset) return { asset: undefined };
    const [building, floor, location, inspections, floors, locations] = await Promise.all([
      db.buildings.get(asset.buildingId), asset.floorId ? db.floors.get(asset.floorId) : undefined,
      asset.locationId ? db.locations.get(asset.locationId) : undefined,
      db.inspections.where('assetId').equals(assetId).filter((i) => i.status !== 'discarded').toArray(),
      db.floors.where('buildingId').equals(asset.buildingId).toArray(), db.locations.where('buildingId').equals(asset.buildingId).toArray(),
    ]);
    return { asset, building, floor, location, floors, locations, inspections: inspections.sort((a, b) => b.header.inspectionDate.localeCompare(a.header.inspectionDate) || b.createdAt.localeCompare(a.createdAt)) };
  }, [assetId]);
  if (!data) return <Skeleton />;
  const { asset } = data;
  if (!asset) return <Empty title="Asset not found" />;
  const { building, floor, location, inspections } = data;
  const draft = inspections.find((i) => (i.status === 'draft' || i.status === 'returned') && i.createdBy === user.id);
  const failed = inspections.find((i) => i.id === asset.lastInspectionId);
  const needsRetest = asset.status === 'out_of_service' || asset.status === 'retest_required';

  const lock = quarterLock(asset);
  const q = quarterOf();
  const lastSigned = inspections.find((i) => i.id === asset.lastInspectionId);
  const canRedo = !!lastSigned && (lastSigned.status === 'finalized' || lastSigned.status === 'submitted') && can.inspect(user.role) && !draft;
  const start = async () => {
    if (draft) return nav(`/inspections/${draft.id}`);
    try {
      const id = await createInspection(asset, user, needsRetest && failed ? { kind: 'retest', retestOf: failed.id } : {});
      nav(`/inspections/${id}`);
    } catch (e) { toast((e as Error).message, 'err'); }
  };
  const make = asset.manufacturer ?? (asset.candidateMakes.length ? `${asset.candidateMakes.join(' or ')} (to confirm)` : null);
  // Inventory notes that are not simply an empty field.
  const NOTE_FLAGS: DataFlag[] = ['MAKE_AMBIGUOUS', 'AGE_ESTIMATED', 'AGE_AMBIGUOUS', 'TYPE_INFERRED', 'QTY_RECONCILED', 'TAKEN_FOR_REPLACEMENT'];
  const flags = asset.dataFlags.filter((f) => NOTE_FLAGS.includes(f));

  return (
    <>
      <PageHeader back={`/sites/${asset.buildingId}`}
        title={<span className="flex items-center gap-4">
          <ProductPhoto asset={asset} canEdit={can.inspect(user.role)} tone={asset.status === 'out_of_service' ? 'red' : asset.status === 'retest_required' ? 'amber' : 'default'} />
          <span className="min-w-0">
            <span className="block break-all text-[26px] sm:text-[34px]">{asset.assetTag}</span>
            <span className="mt-1 block text-[15px] font-medium tracking-normal text-slate-500">{EQUIPMENT_LABELS[asset.equipmentType]} · {building?.name}, {building?.city}</span>
          </span>
        </span>}
        subtitle={<span className="mt-1 flex flex-col gap-2.5">
          <span className={make ? 'flex items-start gap-2 text-[17px] font-semibold leading-snug text-slate-900' : 'text-[15px] text-slate-400'}>
            {make && <Factory className="mt-1 h-4 w-4 shrink-0 text-brand-600" strokeWidth={2.2} />}{make ?? 'Make not recorded'}
          </span>
          <span className="flex flex-wrap items-center gap-2"><AssetStatusBadge status={asset.status} /><QuarterBadge asset={asset} /></span>
        </span>}
        actions={asset.status === 'not_on_site' ? (can.inspect(user.role) ? <Button size="lg" onClick={() => void updateAsset(asset, { status: 'in_service' }).then(() => toast('Back on site – inspect it as usual'))}>Back on site</Button> : undefined)
          : can.inspect(user.role) && (draft || !lock) ? <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <Button size="lg" onClick={async () => { if (await dialogs.confirm(`${asset.assetTag} is not at the site? It is left out of inspections and reports until it is back.`, { confirmLabel: 'Not on site' })) void updateAsset(asset, { status: 'not_on_site' }).then(() => toast('Marked not on site')); }}>Not on site</Button><Button variant={needsRetest ? 'danger' : 'primary'} size="lg" className="w-full sm:w-auto" icon={<ClipboardCheck className="h-5 w-5" />} onClick={start}>
          {draft ? 'Continue inspection' : needsRetest ? 'Re-inspect' : 'Start inspection'}</Button></div> : undefined} />

      {lock && !draft && (
        <div data-quarter-done className="mb-6 flex flex-wrap items-center gap-3 rounded-[20px] bg-emerald-500/[.09] p-4 ring-1 ring-emerald-500/20 sm:p-5">
          <CircleCheck className="h-7 w-7 shrink-0 text-emerald-600" />
          <div className="min-w-0 flex-1">
            <div className="text-[17px] font-semibold text-emerald-900">Done for {quarterName(lock.quarter)}</div>
            <div className="text-[15px] text-emerald-900/75">Inspected {formatDate(lock.lastDate)}{lastSigned?.header.technician ? ` by ${lastSigned.header.technician}` : ''}. The {quarterName(lock.opens)} inspection opens on {formatDate(lock.opens.from)}.</div>
          </div>
          <div className="flex gap-2">
            {lastSigned && <Button size="sm" icon={<FileText className="h-4 w-4" />} onClick={() => downloadInspectionPack(lastSigned.id).catch((e) => toast(e.message, 'err'))}>Certificate</Button>}
            {canRedo && <Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setRedo(true)} data-redo>Redo</Button>}
          </div>
        </div>
      )}

      {asset.status === 'out_of_service' && (
        <div className="mb-6 flex gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div><div className="font-semibold">Do not use</div><div className="text-[15px] leading-snug" data-fix>{asset.statusReason}</div></div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-6">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between"><div className="font-semibold">Equipment details</div>
              {can.manageSites(user.role) && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)}>Edit</Button>}</div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-3">
              <Item k="Manufacturer / Brand" v={asset.manufacturer ?? (asset.candidateMakes.length ? `One of: ${asset.candidateMakes.join(', ')}` : null)} />
              <Item k="Model" v={asset.model} />
              <Item k="Serial number" v={asset.serialNumber} />
              <Item k="Floor" v={floorLabel(floor) || undefined} />
              <Item k="Location" v={location?.name} />
              <Item k="Installed / purchased" v={asset.installDate ? `${formatDate(asset.installDate)}${asset.installDateEstimated ? ' (estimated)' : ''}` : null} />
              <Item k="Last inspected" v={formatDate(asset.lastInspectionDate)} />
              <Item k="Next inspection" v={lock ? `${quarterName(lock.opens)} · opens ${formatDate(lock.opens.from)}` : `${quarterName(q)} · by ${formatDate(q.to)}`} />
              <Item k="Age (inventory)" v={asset.ageRaw} />
            </dl>
          </Card>

          {asset.openDefects.length > 0 && (
            <Card className="p-5">
              <div className="mb-3 flex items-center gap-2 font-semibold"><TriangleAlert className="h-5 w-5 text-rose-500" />Open defects</div>
              <ul className="space-y-3">
                {asset.openDefects.map((d) => (
                  <li key={`${d.inspectionId}-${d.checkNo}`} className="rounded-xl bg-rose-50/60 p-3 text-sm ring-1 ring-rose-100">
                    <div className="font-medium">{d.checkNo === 'TEST' ? 'Load test' : `#${d.checkNo}`} {d.label} {d.safetyCritical && <Badge tone="red">Safety-critical</Badge>}</div>
                    <div className="mt-1 text-slate-600">{d.remark}</div>
                    <div className="mt-1 text-xs text-slate-500">Raised {formatDate(d.raisedAt)} · Corrective action {d.correctiveActionRef || '—'}</div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-5">
              <span className="font-semibold">Inspection history</span>
              {canRedo && !lock && <button type="button" onClick={() => setRedo(true)} data-redo className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-brand-700 hover:underline"><RotateCcw className="h-4 w-4" />Redo last inspection</button>}
            </div>
            {inspections.length === 0 ? <Empty title="Not inspected yet" icon={<CalendarClock className="h-6 w-6" />}>One inspection a quarter. This unit is due in {quarterName(q)}, by {formatDate(q.to)}.</Empty> : (
              <ol className="relative mx-5 mb-5 border-l border-slate-200">
                {inspections.map((i) => (
                  <li key={i.id} className="ml-5 py-3">
                    <span className={`absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${i.result.defectsIdentified ? 'bg-rose-500' : i.status === 'draft' ? 'bg-slate-300' : 'bg-emerald-500'}`} />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link to={`/inspections/${i.id}`} className="font-medium hover:text-brand-700">{formatDate(i.header.inspectionDate)} · {i.kind === 'retest' ? 'Re-test' : 'Routine'}</Link>
                      <div className="flex items-center gap-2"><InspectionStatusBadge status={i.status} />
                        {i.status !== 'draft' && <button title="Download PDF" onClick={() => downloadInspectionPack(i.id).catch((e) => toast(e.message, 'err'))} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><FileText className="h-4 w-4" /></button>}
                      </div>
                    </div>
                    <div className="text-sm text-slate-500">{(i.voiceNotes?.length ?? 0) > 0 && <span className="mr-1.5 inline-flex items-center gap-1 font-medium text-brand-700"><Mic className="h-3.5 w-3.5" />Voice note ·</span>}{i.header.technician || 'No technician'} · {i.result.defectsIdentified ? `${i.checks.filter((c) => c.status === 'F').length} fail, ${i.checks.filter((c) => c.status === 'RECT').length} rectified` : i.status === 'draft' ? 'In progress' : 'All checks passed'}</div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {flags.length > 0 && (
            <Card className="p-5">
              <div className="mb-1 font-semibold">Inventory notes</div>
              <div className="mb-3 text-sm text-slate-500">How this unit was read from the inventory sheet.</div>
              <ul className="space-y-2">{flags.map((f) => <li key={f} className="flex items-center gap-2 text-sm"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{DATA_FLAG_LABELS[f]}</li>)}</ul>
            </Card>
          )}
          {asset.importSource && (
            <Card className="p-5">
              <div className="mb-3 flex items-center gap-2 font-semibold"><Database className="h-4 w-4 text-slate-400" />Inventory source</div>
              <div className="mb-2 text-xs text-slate-500">{asset.importSource.sheet}, row {asset.importSource.row}</div>
              <dl className="space-y-1.5 text-sm">
                {Object.entries(asset.importSource.raw).map(([k, v]) => <div key={k} className="grid grid-cols-[110px_1fr] gap-2"><dt className="text-slate-500">{k.trim()}</dt><dd className="break-words">{v}</dd></div>)}
              </dl>
            </Card>
          )}
        </div>
      </div>
      {lastSigned && canRedo && <RedoSheet open={redo} onClose={() => setRedo(false)} insp={lastSigned} asset={asset} />}
      <EditAsset open={edit} onClose={() => setEdit(false)} asset={asset} floors={data.floors ?? []} locations={data.locations ?? []} onSaved={() => toast('Asset updated')} />
    </>
  );
}

/** The unit's picture: the real photo of its product when there is one; staff can add or change it (one photo per model). */
function ProductPhoto({ asset, canEdit, tone }: { asset: Asset; canEdit: boolean; tone: 'default' | 'red' | 'amber' }) {
  const toast = useToast();
  const photos = useProductPhotos();
  const [busy, setBusy] = useState(false);
  const photo = productPhotoFor(asset, photos);
  const known = productKeys(asset).length > 0;
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try { const name = await uploadProductPhoto(asset, file); toast(`Photo saved for every ${name}`); }
    catch (e) { toast((e as Error).message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5" data-product>
      <EquipmentAvatar type={asset.equipmentType} size={photo ? 96 : 76} tone={tone} photo={photo} />
      {canEdit && known && (
        <label className="inline-flex cursor-pointer items-center gap-1 text-[12.5px] font-semibold text-brand-700 hover:underline" data-product-photo-add>
          <Camera className="h-3.5 w-3.5" />{busy ? 'Saving…' : photo ? 'Change photo' : `Add ${productLabel(asset) || 'product'} photo`}
          <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      )}
    </div>
  );
}

function Item({ k, v }: { k: string; v: string | null | undefined }) {
  return <div><dt className="text-xs text-slate-500">{k}</dt><dd className={v ? 'mt-0.5 font-medium' : 'mt-0.5 font-medium text-amber-700'}>{v || 'Missing'}</dd></div>;
}

function EditAsset({ open, onClose, asset, floors, locations, onSaved }: { open: boolean; onClose: () => void; asset: Asset; floors: { id: string; name: string; block?: string | null; sortOrder: number }[]; locations: { id: string; floorId: string; name: string }[]; onSaved: () => void }) {
  const [f, setF] = useState({ serialNumber: asset.serialNumber ?? '', manufacturer: asset.manufacturer ?? '', model: asset.model ?? '', installDate: asset.installDate ?? '', floorId: asset.floorId ?? '', locationId: asset.locationId ?? '' });
  return (
    <Sheet open={open} onClose={onClose} title="Edit equipment details" footer={<Button variant="primary" className="flex-1" onClick={async () => {
      await updateAsset(asset, { serialNumber: f.serialNumber || null, manufacturer: f.manufacturer || null, model: f.model || null, installDate: f.installDate || null, floorId: f.floorId || null, locationId: f.locationId || null });
      onSaved(); onClose();
    }}>Save changes</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Serial number"><input className="input" value={f.serialNumber} onChange={(e) => setF({ ...f, serialNumber: e.target.value })} /></Field>
        <Field label="Manufacturer / Brand" hint={asset.candidateMakes.length ? `Inventory lists: ${asset.candidateMakes.join(', ')}` : undefined}>
          <input className="input" value={f.manufacturer} onChange={(e) => setF({ ...f, manufacturer: e.target.value })} />
          <Suggestions items={asset.candidateMakes.filter((m) => m !== f.manufacturer)} onPick={(m) => setF({ ...f, manufacturer: m })} />
        </Field>
        <Field label="Model"><input className="input" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
        <Field label="Date of installation / purchase"><DateField clearable max={todayISO()} placeholder="Not recorded" value={f.installDate} onChange={(v) => setF({ ...f, installDate: v })} ariaLabel="Date of installation or purchase" /></Field>
        <div className="sm:col-span-2 rounded-[16px] bg-slate-500/[.05] p-3.5">
          <UnitPlace site={{ id: asset.buildingId, clientId: asset.clientId }} floors={floors as Floor[]} floorId={f.floorId || null}
            onPick={(x) => setF((cur) => ({ ...cur, floorId: x.id, locationId: '' }))} />
        </div>
        <Field label="Location"><Select value={f.locationId} disabled={!f.floorId} onChange={(v) => setF({ ...f, locationId: v })} ariaLabel="Location" placeholder={f.floorId ? 'No specific location' : 'Choose a floor first'}
          options={[{ value: '', label: 'No specific location', text: 'No specific location' }, ...locations.filter((l) => l.floorId === f.floorId).map((x) => ({ value: x.id, label: x.name, text: x.name }))]} /></Field>
      </div>
      <p className="mt-4 text-xs text-slate-500">Every change is recorded in the audit trail with your name and the time.</p>
    </Sheet>
  );
}
