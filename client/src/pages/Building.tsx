import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, Building2, CalendarPlus, Check, ChevronDown, ChevronRight, ClipboardCheck, Ellipsis, Factory, FileText, Phone, Plus, SquareCheck, Trash2, X } from 'lucide-react';
import {
  dayLabel, daysLeftIn, EQUIPMENT_LABELS, formatDate, missingDetails, needsInspection, quarterLabel, quarterLock, quarterName, quarterOf, type Asset, type EquipmentType, peopleLabel, timeLabel
} from '@think/shared';
import { db } from '../lib/db.ts';
import { can, useDismissed, useUser } from '../lib/hooks.ts';
import { openOrCreateInspection, setSiteClosed, updateAsset, upsertFloor, upsertLocation } from '../lib/store.ts';
import { AssetStatusBadge, Badge, Bar, Button, Card, Chip, cx, DismissButton, Empty, EquipmentAvatar, Field, PageHeader, QuarterBadge, SearchField, Sheet, useToast } from '../components/ui.tsx';
import { Select } from '../components/Pickers.tsx';
import { ContactLine, ContactsSheet, DateTile, nextVisit, ScheduleSheet } from '../components/Plan.tsx';
import { SiteLocation } from '../components/SiteMap.tsx';
import { productPhotoFor, useProductPhotos } from '../lib/products.ts';
import { downloadSiteReport } from '../lib/siteReportDownload.ts';
import { PoCell, PurchaseOrderSheet } from '../components/Documents.tsx';
import { Skeleton } from './Dashboard.tsx';
import { rememberSite, textMatches } from '../lib/search.ts';
import { FloorsSheet } from '../components/FloorTools.tsx';
import { useDialogs } from '../components/Dialogs.tsx';
import { blockLabel, compareFloors, floorLabel, siteBlocks } from '@think/shared';
import { BlockField, BuildingsSheet, normalizeFloor } from '../components/FloorTools.tsx';
import { AddUnitSheet } from '../components/UnitTools.tsx';
import { SiteWalk } from '../components/SiteWalk.tsx';
import { sortDocs } from '../components/Documents.tsx';

const UNASSIGNED = '__none';

export function BuildingPage() {
  const { buildingId = '' } = useParams();
  useEffect(() => { if (buildingId) rememberSite(buildingId); }, [buildingId]);
  const [params, setParams] = useSearchParams();
  const user = useUser();
  const products = useProductPhotos();
  const report = async () => { try { await downloadSiteReport(building!); } catch (e) { toast((e as Error).message, 'err'); } };
  const nav = useNavigate();
  const toggleClosed = async () => {
    if (!building) return;
    const closing = !building.closed;
    if (!(await dialogs.confirm(closing ? <>Close <b>{building.name}</b>? It leaves the sites list, schedule and reports. Nothing is deleted, and you can reopen it here any time.</> : <>Reopen <b>{building.name}</b>? It comes back to the sites list, schedule and reports.</>,
      { confirmLabel: closing ? 'Close site' : 'Reopen site', danger: closing }))) return;
    await setSiteClosed(building, closing);
    toast(closing ? `${building.name} closed` : `${building.name} reopened`);
  };
  const toast = useToast();
  const dialogs = useDialogs();
  const hereKey = `think.here.${buildingId}`;
  const here = params.get('here') ?? (() => { try { return sessionStorage.getItem(hereKey) ?? ''; } catch { return ''; } })();
  const [walkBlock, setWalkBlock] = useState<string | null>(null);
  const [showOther, setShowOther] = useState(false);
  const [menu, setMenu] = useState(false);
  const [buildingsOpen, setBuildingsOpen] = useState(false);
  const [addUnit, setAddUnit] = useState(false);
  const [type, setType] = useState<EquipmentType | ''>('');
  const [due, setDue] = useState('');
  const [q, setQ] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveOpen, setMoveOpen] = useState(false);
  const [floorsOpen, setFloorsOpen] = useState(false);
  const [floorEdit, setFloorEdit] = useState<{ id?: string; name: string; block?: string } | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [contacts, setContacts] = useState<{ startNew: boolean } | null>(null);
  const [po, setPo] = useState<{ startNew: boolean } | null>(null);

  const data = useLiveQuery(async () => {
    const [building, floors, locations, assets, visits, documents] = await Promise.all([
      db.buildings.get(buildingId), db.floors.where('buildingId').equals(buildingId).toArray(),
      db.locations.where('buildingId').equals(buildingId).toArray(), db.assets.where('buildingId').equals(buildingId).toArray(),
      db.visits.where('buildingId').equals(buildingId).toArray(),
      db.documents.where('buildingId').equals(buildingId).toArray(),
    ]);
    const client = building ? await db.clients.get(building.clientId) : undefined;
    return { building, client, visits, documents: documents.map(({ blob: _b, ...d }) => d), floors: floors.sort(compareFloors), locations,
      assets: assets.filter((a) => a.status !== 'removed') };
  }, [buildingId]);

  const visible = useMemo(() => {
    if (!data) return [];
    return data.assets.filter((a) => {
      if (type && a.equipmentType !== type) return false;
      if (due === 'oos' && a.status === 'in_service') return false;
      if (due === 'todo' && !needsInspection(a)) return false;
      if (due === 'missing' && !missingDetails(a).length) return false;
      if (q && !textMatches(q, a.assetTag, a.manufacturer, a.model, a.serialNumber, EQUIPMENT_LABELS[a.equipmentType])) return false;
      return true;
    }).sort((a, b) => Number(needsInspection(b)) - Number(needsInspection(a)) || a.assetTag.localeCompare(b.assetTag, undefined, { numeric: true }));
  }, [data, type, due, q]);

  if (!data) return <Skeleton />;
  if (!data.building) return <Empty title="Site not found" />;
  const { building, floors, locations, assets } = data;
  const staff = can.manageSites(user.role);
  const unassigned = assets.filter((a) => !a.floorId).length;
  const floorName = (id: string | null) => floorLabel(floors.find((f) => f.id === id));
  const blocks = siteBlocks(floors);
  const locName = (id: string | null) => locations.find((l) => l.id === id)?.name;
  const types = [...new Set(assets.map((a) => a.equipmentType))];
  const quarter = quarterOf();
  const kp = {
    oos: assets.filter((a) => a.status !== 'in_service' && a.status !== 'not_on_site').length,
    away: assets.filter((a) => a.status === 'not_on_site').length,
    todo: assets.filter((a) => needsInspection(a)).length,
    missing: assets.filter((a) => missingDetails(a).length > 0).length,
  };
  const doneQ = assets.length - kp.away - kp.todo;
  const visit = nextVisit(data.visits, buildingId);

  const setHere = (id: string) => {
    const p = new URLSearchParams(params); if (id) p.set('here', id); else p.delete('here'); setParams(p, { replace: true });
    try { if (id) sessionStorage.setItem(hereKey, id); else sessionStorage.removeItem(hereKey); } catch { /* private mode */ }
  };
  const hereFloor = floors.find((f) => f.id === here);
  const block = walkBlock ?? (hereFloor ? (hereFloor.block ?? '').trim() : blocks[0] ?? '');
  const groups = hereFloor
    ? [{ key: 'here', title: `On ${floorLabel(hereFloor)}`, items: visible.filter((a) => a.floorId === hereFloor.id) },
       { key: 'none', title: 'Floor not recorded yet', items: visible.filter((a) => !a.floorId) },
       { key: 'other', title: 'On other floors', items: visible.filter((a) => a.floorId && a.floorId !== hereFloor.id) }]
    : [{ key: 'all', title: '', items: visible }];
  const contact = (building.contacts ?? []).find((c) => c.phone) ?? (building.contacts ?? [])[0];
  const latestPo = sortDocs(data.documents.filter((d) => !d.deleted))[0];
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const startInspection = async (a: Asset) => {
    try {
      // Standing on a floor: a unit with no floor yet gets it, so the certificate says where it is.
      let unit = a;
      if (hereFloor && !a.floorId) { await updateAsset(a, { floorId: hereFloor.id, locationId: null }); unit = { ...a, floorId: hereFloor.id, locationId: null }; }
      nav(`/inspections/${await openOrCreateInspection(unit, user)}`);
    } catch (e) { toast((e as Error).message, 'err'); }
  };

  return (
    <>
      <PageHeader back={(window.history.state as { idx?: number } | null)?.idx ? true : '/sites'} title={<span className="flex items-center justify-between gap-3">{building.name}
          <span className="relative sm:hidden">
            <button type="button" onClick={() => setMenu(!menu)} aria-label="More for this site" data-site-menu
              className="grid h-10 w-10 place-items-center rounded-full bg-black/[.05] text-slate-700 active:scale-95"><Ellipsis className="h-5 w-5" /></button>
            {menu && <>
              <span className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
              <span className="absolute right-0 top-12 z-40 flex w-56 flex-col overflow-hidden rounded-[16px] bg-white p-1.5 text-[16px] font-medium tracking-normal shadow-lift ring-1 ring-black/5">
                {staff && <button type="button" className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left hover:bg-black/[.04]" onClick={() => { setMenu(false); setAddUnit(true); }}><Plus className="h-5 w-5 text-brand-600" />Add unit</button>}
                {staff && <button type="button" className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left hover:bg-black/[.04]" onClick={() => { setMenu(false); setBuildingsOpen(true); }}><Building2 className="h-5 w-5 text-slate-500" />Buildings</button>}
                <button type="button" data-site-report className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left hover:bg-black/[.04]" onClick={() => { setMenu(false); void report(); }}><FileText className="h-5 w-5 text-slate-500" />Inspection report (PDF)</button>
                {staff && <button type="button" data-site-close className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left hover:bg-black/[.04]" onClick={() => { setMenu(false); void toggleClosed(); }}><Archive className="h-5 w-5 text-slate-500" />{building.closed ? 'Reopen site' : 'Close site'}</button>}
              </span>
            </>}
          </span>
        </span>}
        subtitle={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {building.closed && <span className="rounded-[7px] bg-red-600 px-2 py-0.5 text-[13px] font-bold text-white" data-closed-tag>Closed</span>}
          {data.client?.name && <span className="rounded-[7px] bg-ink-950 px-2 py-0.5 text-[13px] font-bold tracking-[0.02em] text-white">{data.client.name}</span>}
          <span>{building.city} · {assets.length} units{blocks.length > 1 ? ` · ${blocks.length} buildings` : ''}<span className="hidden sm:inline"> · {floors.length} floor{floors.length === 1 ? '' : 's'} recorded{building.notes ? ` · ${building.notes}` : ''}</span></span>
        </span>}
        actions={<div className="hidden flex-wrap gap-2 sm:flex">
          {staff && <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setAddUnit(true)} data-add-unit>Add unit</Button>}
          {staff && <Button icon={<Building2 className="h-4 w-4" />} onClick={() => setBuildingsOpen(true)} data-buildings-button>Buildings{blocks.length > 1 ? ` · ${blocks.length}` : ''}</Button>}
          <Button icon={<FileText className="h-4 w-4" />} onClick={() => void report()} data-site-report-desktop>Inspection report</Button>
          {staff && <Button icon={<Archive className="h-4 w-4" />} onClick={() => void toggleClosed()} data-site-close-desktop>{building.closed ? 'Reopen site' : 'Close site'}</Button>}
        </div>} />

      {/* Phone: one compact card instead of the four-panel summary */}
      <Card className="mb-4 overflow-hidden md:hidden" data-site-compact>
        <div className="p-4">
          <div className="flex items-baseline justify-between gap-2">
            <span><b className="text-[22px] tabular tracking-[-0.02em]">{doneQ}</b><span className="text-[15px] text-slate-500"> of {assets.length} done</span></span>
            <span className="text-[13px] text-slate-500">{kp.todo ? `${kp.todo} to do · ${daysLeftIn(quarter)} days left` : `All done for ${quarterName(quarter)}`}{kp.away ? ` · ${kp.away} not on site` : ''}</span>
          </div>
          <div className="mt-2"><Bar value={assets.length ? (doneQ / assets.length) * 100 : 0} tone="brand" /></div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {contact?.phone
              ? <a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`} className="flex flex-col items-center gap-1 rounded-[14px] bg-emerald-500/[.08] px-1 py-2.5 text-center active:scale-[.98]"><Phone className="h-5 w-5 text-emerald-600" /><span className="w-full truncate px-1 text-[13px] font-semibold text-slate-800">Call {contact.name.split(' ')[0]}</span></a>
              : <button type="button" onClick={() => setContacts({ startNew: true })} className="flex flex-col items-center gap-1 rounded-[14px] bg-black/[.04] px-1 py-2.5 active:scale-[.98]"><Phone className="h-5 w-5 text-slate-500" /><span className="text-[13px] font-semibold text-slate-600">Add SPOC</span></button>}
            <button type="button" onClick={() => setPo({ startNew: !latestPo })} className="flex flex-col items-center gap-1 rounded-[14px] bg-black/[.04] px-1 py-2.5 active:scale-[.98]"><FileText className="h-5 w-5 text-slate-500" /><span className="w-full truncate px-1 text-[13px] font-semibold text-slate-700">{latestPo ? `PO ${latestPo.number.split('-')[0]}` : 'Add PO'}</span></button>
            <button type="button" onClick={() => setPlanOpen(true)} className="flex flex-col items-center gap-1 rounded-[14px] bg-black/[.04] px-1 py-2.5 active:scale-[.98]"><CalendarPlus className="h-5 w-5 text-slate-500" /><span className="w-full truncate px-1 text-[13px] font-semibold text-slate-700">{visit ? dayLabel(visit.date) : 'Plan visit'}</span></button>
          </div>
          {(building.contacts?.length ?? 0) > 0 && (
            <button type="button" onClick={() => setContacts({ startNew: false })} data-spoc-row
              className="mt-2.5 flex w-full items-center gap-2 rounded-[12px] bg-black/[.03] px-3 py-2 text-left text-[14px] active:bg-black/[.06]">
              <span className="shrink-0 font-semibold text-slate-500">SPOC</span>
              <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{building.contacts!.map((c) => c.name).join(' · ')}</span>
              <span className="shrink-0 font-semibold text-brand-700">Add / edit</span>
            </button>
          )}
        </div>
        <SiteLocation building={building} canEdit={can.manageSites(user.role)} />
      </Card>

      {/* At a glance: this quarter, who to call, when we go */}
      <Card className="mb-6 hidden overflow-hidden md:block">
        <div className="grid grid-cols-1 gap-px bg-black/[.08] md:grid-cols-2 2xl:grid-cols-4">
        <div className="bg-white p-4 sm:p-5">
          <div className="mb-2.5 text-[13px] font-semibold text-slate-500">{quarterLabel(quarter)}</div>
          <div className="flex items-baseline gap-1.5"><span className="text-[26px] font-bold leading-none tracking-[-0.02em] tabular">{doneQ}</span><span className="text-[15px] text-slate-500">of {assets.length} done</span></div>
          <div className="mt-2.5"><Bar value={assets.length ? (doneQ / assets.length) * 100 : 0} tone="brand" /></div>
          <div className="mt-2 text-[13px] text-slate-500">{kp.todo === 0 ? `Every unit is done for ${quarterName(quarter)}` : `${kp.todo} to inspect · ${daysLeftIn(quarter)} days left`}{kp.away ? ` · ${kp.away} not on site` : ''}</div>
        </div>
        <div className="bg-white p-4 sm:p-5">
          <div className="mb-2.5 text-[13px] font-semibold text-slate-500">SPOC</div>
          <ContactLine building={building} onManage={(startNew) => setContacts({ startNew })} />
        </div>
        <div className="bg-white p-4 sm:p-5">
          <div className="mb-2.5 text-[13px] font-semibold text-slate-500">Purchase order</div>
          <PoCell docs={data.documents} onOpen={(startNew) => setPo({ startNew })} />
        </div>
        <div className="bg-white p-4 sm:p-5">
          <div className="mb-2.5 text-[13px] font-semibold text-slate-500">Next visit</div>
          {visit ? (
            <button type="button" onClick={() => setPlanOpen(true)} data-next-visit className="flex w-full items-center gap-3 text-left transition active:opacity-70">
              <DateTile date={visit.date} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16px] font-semibold">{dayLabel(visit.date)}, {timeLabel(visit.time)}{visit.inspector ? ` · ${peopleLabel(visit.inspector, true)}` : ''}</span>
                <span className="block truncate text-[14px] text-slate-500">{visit.note || (visit.inspector ? 'Planned' : 'Inspector not decided yet')}</span>
              </span>
              <span className="shrink-0 text-[15px] font-semibold text-brand-700">Change</span>
            </button>
          ) : (
            <button type="button" onClick={() => setPlanOpen(true)} data-plan-visit className="flex w-full items-center gap-3 text-left transition active:opacity-70">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[12px] border border-dashed border-brand-300 bg-brand-50 text-brand-600"><CalendarPlus className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-semibold text-brand-700">Plan a visit</span>
                <span className="block truncate text-[14px] text-slate-500">Pick the day and who goes</span>
              </span>
            </button>
          )}
        </div>
        </div>
        <SiteLocation building={building} canEdit={can.manageSites(user.role)} />
      </Card>

      {can.inspect(user.role) && (
        <SiteWalk floors={floors} assets={assets} here={here} onHere={setHere} block={block} onBlock={(b) => { setWalkBlock(b); }}
          type={type} onType={setType} canEdit={staff}
          onStart={(t) => {
            const todo = assets.filter((a) => a.equipmentType === t && needsInspection(a));
            const rank = (a: Asset) => (hereFloor && a.floorId === hereFloor.id ? 0 : !a.floorId ? 1 : 2);
            const next = todo.sort((a, b) => rank(a) - rank(b) || a.assetTag.localeCompare(b.assetTag, undefined, { numeric: true }))[0];
            if (next) startInspection(next); else toast(`Every ${EQUIPMENT_LABELS[t].toLowerCase()} here is done for ${quarterName(quarter)}`);
          }}
          onAddFloor={(b) => setFloorEdit({ name: '', block: b })} />
      )}

      {/* One toolbar: search, what to show, type, floor */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchField id="site-search" className="order-1 min-w-0 flex-1 sm:w-72 sm:flex-none" placeholder="Asset ID, make, serial" value={q} onChange={setQ} />
        {staff && <Button variant={selecting ? 'dark' : 'secondary'} className="order-2 !hidden !h-11 sm:order-last sm:ml-auto sm:!inline-flex" icon={<SquareCheck className="h-4 w-4" />}
          onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}>{selecting ? 'Done' : 'Select'}</Button>}
        <div className="order-3 hidden w-full sm:order-2 sm:block sm:w-52">
          <Select ariaLabel="Show" className="!h-11 !py-0 !px-3 text-[15px] sm:!px-3.5" value={due} onChange={setDue}
            options={[{ value: '', label: <>All units · {assets.length}</>, short: <>All units · {assets.length}</>, text: 'All units' }, { value: 'todo', label: <>To inspect · {kp.todo}</>, short: <>To inspect · {kp.todo}</>, text: 'To inspect' },
              ...(kp.missing ? [{ value: 'missing', label: <>Missing details · {kp.missing}</>, short: <>Missing details · {kp.missing}</>, text: 'Missing details' }] : []),
              ...(kp.oos ? [{ value: 'oos', label: <>Needs re-test · {kp.oos}</>, short: <>Needs re-test · {kp.oos}</>, text: 'Needs re-test' }] : [])]} />
        </div>
      </div>

      {visible.length === 0 ? <Card><Empty title="No units match" /></Card> : groups.map((g) => g.items.length === 0 ? null : (
      <div key={g.key} className="mb-4">
        {g.title && (
          g.key === 'other'
            ? <button type="button" onClick={() => setShowOther(!showOther)} className="mb-2 flex items-center gap-1.5 px-1 text-[13px] font-semibold uppercase tracking-[0.04em] text-slate-500">{g.title} · {g.items.length}<ChevronDown className={cx('h-4 w-4 transition', showOther && 'rotate-180')} /></button>
            : <div className="mb-2 px-1 text-[13px] font-semibold uppercase tracking-[0.04em] text-slate-500">{g.title} · {g.items.length}</div>
        )}
        {(g.key !== 'other' || showOther) && (
      <Card className="overflow-hidden">
          <ul className="divide-y divide-slate-100">
            {g.items.map((a) => {
              const lock = quarterLock(a);
              const retest = a.status === 'out_of_service' || a.status === 'retest_required';
              const where = [floorName(a.floorId), locName(a.locationId)].filter(Boolean).join(', ');
              return (
              <li key={a.id} data-unit={a.assetTag} className={cx('flex items-center gap-3 px-4 py-3.5 sm:px-5', selected.has(a.id) && 'bg-brand-50/60')}>
                {selecting && <input type="checkbox" className="h-5 w-5 accent-brand-600" checked={selected.has(a.id)} onChange={() => toggle(a.id)} />}
                <Link to={`/assets/${a.id}`} className="flex min-w-0 flex-1 items-center gap-3.5" onClick={(e) => { if (selecting) { e.preventDefault(); toggle(a.id); } }}>
                  <EquipmentAvatar type={a.equipmentType} size={58} photo={productPhotoFor(a, products)} tone={a.status === 'out_of_service' ? 'red' : a.status === 'retest_required' ? 'amber' : 'default'} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[17px] font-semibold tracking-[-0.01em]">{a.assetTag}</span>
                      {a.status !== 'in_service' && <AssetStatusBadge status={a.status} />}
                    </div>
                    <Make asset={a} />
                    {a.status === 'out_of_service' && a.statusReason && (
                      <div className="mt-1 line-clamp-2 text-[13.5px] font-medium leading-snug text-rose-700" data-fix>{a.statusReason}</div>
                    )}
                    <div className="mt-0.5 truncate text-[13px] text-slate-500">
                      {EQUIPMENT_LABELS[a.equipmentType]}{where ? ` · ${where}` : ''} · {a.lastInspectionDate ? `Last inspected ${formatDate(a.lastInspectionDate)}` : 'Never inspected'}
                    </div>
                  </div>
                  <div className="hidden sm:block"><QuarterBadge asset={a} short /></div>
                </Link>
                {!selecting && can.inspect(user.role) && (retest ? (
                  <Button size="sm" variant="danger" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => startInspection(a)} aria-label={`Re-inspect ${a.assetTag}`}>
                    <span>Re-inspect</span>
                  </Button>
                ) : lock ? (
                  <span title={`Done for ${quarterName(lock.quarter)}. The ${quarterName(lock.opens)} inspection opens on ${formatDate(lock.opens.from)}.`}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-500/[.14] text-emerald-600 sm:hidden" aria-label={`Done for ${quarterName(lock.quarter)}`}>
                    <Check className="h-5 w-5" strokeWidth={2.6} />
                  </span>
                ) : (
                  <Button size="sm" variant="primary" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => startInspection(a)} aria-label={`Inspect ${a.assetTag}`}>
                    <span>Inspect</span>
                  </Button>
                ))}
                {!selecting && !can.inspect(user.role) && <ChevronRight className="h-5 w-5 text-slate-300" />}
              </li>
              );
            })}
          </ul>
      </Card>
        )}
      </div>
      ))}

      {selecting && selected.size > 0 && (
        <div className="fixed inset-x-0 bottom-20 z-30 flex justify-center px-4 lg:bottom-6 lg:pl-[264px]">
          <div className="animate-rise flex items-center gap-3 rounded-2xl bg-ink-950 px-4 py-3 text-white shadow-lift">
            <span className="text-sm">{selected.size} selected</span>
            <Button size="sm" variant="primary" onClick={() => setMoveOpen(true)}>Move to floor…</Button>
            <button onClick={() => setSelected(new Set())} className="rounded-lg p-1 text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}

      <MoveSheet open={moveOpen} onClose={() => setMoveOpen(false)} floors={floors} locations={locations}
        onMove={async (floorId, locationId) => {
          for (const id of selected) { const a = assets.find((x) => x.id === id); if (a) await updateAsset(a, { floorId, locationId }); }
          toast(`${selected.size} asset${selected.size > 1 ? 's' : ''} moved`); setSelected(new Set()); setSelecting(false); setMoveOpen(false);
        }} />

      <ScheduleSheet open={planOpen} onClose={() => setPlanOpen(false)} building={building} visit={visit} left={kp.todo} />
      {contacts && <ContactsSheet open onClose={() => setContacts(null)} building={building} startNew={contacts.startNew} />}
      {po && <PurchaseOrderSheet open onClose={() => setPo(null)} building={building} docs={data.documents} startNew={po.startNew} />}
      <AddUnitSheet open={addUnit} onClose={() => setAddUnit(false)} site={building} clientCode={data.client?.code} assets={assets} floors={floors} />
      <BuildingsSheet open={buildingsOpen} onClose={() => setBuildingsOpen(false)} site={building} floors={floors} assets={assets} />
      <FloorsSheet open={floorsOpen} onClose={() => setFloorsOpen(false)} building={{ id: buildingId, clientId: building.clientId }} floors={floors} />
      <Sheet open={!!floorEdit} onClose={() => setFloorEdit(null)} title={floorEdit?.id ? 'Edit floor' : 'Add floor'} footer={<>
        {floorEdit?.id && <Button variant="ghost" className="text-rose-600" icon={<Trash2 className="h-4 w-4" />} onClick={async () => {
          if (assets.some((a) => a.floorId === floorEdit.id)) { toast('Move the assets off this floor first', 'err'); return; }
          const f = floors.find((x) => x.id === floorEdit.id)!;
          await upsertFloor({ ...f, deleted: true }); setHere(''); setFloorEdit(null); toast('Floor removed');
        }}>Delete</Button>}
        <Button variant="primary" className="flex-1" disabled={!floorEdit?.name.trim()} onClick={async () => {
          const existing = floors.find((x) => x.id === floorEdit!.id);
          const norm = normalizeFloor(floorEdit!.name) ?? { name: floorEdit!.name.trim(), sortOrder: floorOrder(floorEdit!.name) };
          const blockNow = (floorEdit!.block ?? '').trim();
          const same = floors.find((x) => x.id !== floorEdit!.id && x.name.toLowerCase() === norm.name.toLowerCase() && (x.block ?? '').trim().toLowerCase() === blockNow.toLowerCase());
          if (same) { setHere(same.id); setFloorEdit(null); toast(`${floorLabel(same)} is already there`); return; }
          const id = await upsertFloor({ id: floorEdit!.id, buildingId, clientId: building.clientId, name: norm.name, block: blockNow, sortOrder: existing && existing.name === norm.name ? existing.sortOrder : norm.sortOrder });
          setHere(id); setWalkBlock(blockNow); setFloorEdit(null); toast(`${floorLabel({ name: norm.name, block: blockNow })} saved`);
        }}>Save</Button>
      </>}>
        <div className="space-y-4">
          {(blocks.length > 0 || (floorEdit?.block ?? '') !== '') && <BlockField value={floorEdit?.block ?? ''} blocks={blocks} onChange={(v) => setFloorEdit((f) => f && { ...f, block: v })} />}
          <Field label="Floor" hint={floorEdit?.name.trim() && normalizeFloor(floorEdit.name) ? `Will be saved as: ${normalizeFloor(floorEdit.name)!.name}` : 'Type 8, G (ground), B1 (basement) or a name like Terrace.'}>
            <input autoFocus className="input" value={floorEdit?.name ?? ''} onChange={(e) => setFloorEdit((f) => f && { ...f, name: e.target.value })} />
          </Field>
        </div>
      </Sheet>
    </>
  );
}

function floorOrder(name: string) {
  const n = name.toLowerCase();
  if (/basement|lower/.test(n)) return -Number(n.match(/\d+/)?.[0] ?? 1);
  if (/ground|^gf|lobby/.test(n)) return 0;
  if (/terrace|roof/.test(n)) return 999;
  return Number(n.match(/\d+/)?.[0] ?? 500);
}

function MoveSheet({ open, onClose, floors, locations, onMove }: {
  open: boolean; onClose: () => void; floors: { id: string; name: string; block?: string | null }[]; locations: { id: string; floorId: string; name: string }[];
  onMove: (floorId: string | null, locationId: string | null) => void;
}) {
  const [floorId, setFloorId] = useState('');
  const [locId, setLocId] = useState('');
  return (
    <Sheet open={open} onClose={onClose} title="Move to floor" footer={<Button variant="primary" className="flex-1" disabled={!floorId} onClick={() => onMove(floorId === UNASSIGNED ? null : floorId, locId || null)}>Move</Button>}>
      <div className="space-y-4">
        <Field label="Floor">
          <Select value={floorId} onChange={(v) => { setFloorId(v); setLocId(''); }} placeholder="Choose a floor" ariaLabel="Floor"
            options={[...floors.map((f) => ({ value: f.id, label: floorLabel(f), text: floorLabel(f) })), { value: UNASSIGNED, label: 'Unassigned', text: 'Unassigned' }]} />
        </Field>
        {floorId && floorId !== UNASSIGNED && (
          <Field label="Location (optional)">
            <Select value={locId} onChange={setLocId} ariaLabel="Location"
              options={[{ value: '', label: 'No specific location', text: 'No specific location' }, ...locations.filter((l) => l.floorId === floorId).map((l) => ({ value: l.id, label: l.name, text: l.name }))]} />
          </Field>
        )}
        {floors.length === 0 && <Badge tone="amber">Add a floor first using “Add floor”.</Badge>}
      </div>
    </Sheet>
  );
}

/** The maker, shown clearly: it is what the client asks about first. */
function Make({ asset }: { asset: Asset }) {
  if (asset.manufacturer) {
    return (
      <div className="mt-1 flex items-start gap-1.5 text-[14.5px] font-semibold leading-snug text-slate-800" title={asset.manufacturer}>
        <Factory className="mt-[3px] h-3.5 w-3.5 shrink-0 text-brand-600" strokeWidth={2.2} />
        <span className="line-clamp-2">{asset.manufacturer}</span>
      </div>
    );
  }
  if (asset.candidateMakes.length) {
    return <div className="mt-1 line-clamp-2 text-[14px] font-medium text-slate-600">{asset.candidateMakes.join(' or ')} <span className="font-normal text-slate-400">(to confirm)</span></div>;
  }
  return <div className="mt-1 text-[14px] text-slate-400">Make not recorded</div>;
}
