import { useEffect, useMemo, useState } from 'react';
import { Building2, Check, Layers, Pencil, Plus } from 'lucide-react';
import { blockLabel, siteBlocks, type Floor } from '@think/shared';
import { upsertFloor } from '../lib/store.ts';
import { Button, cx, Field, Sheet, useToast } from './ui.tsx';

export function ordinal(n: number): string {
  const v = n % 100;
  const suffix = v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** The names for a building with `basements` levels below and `above` levels over the ground floor. */
export function floorNames(basements: number, above: number): { name: string; sortOrder: number }[] {
  const out: { name: string; sortOrder: number }[] = [];
  for (let b = basements; b >= 1; b--) out.push({ name: `Basement ${b}`, sortOrder: -b });
  out.push({ name: 'Ground Floor', sortOrder: 0 });
  for (let i = 1; i <= above; i++) out.push({ name: `${ordinal(i)} Floor`, sortOrder: i });
  return out;
}

/** Adds every floor of a building in one step, skipping any that already exist. */
export function FloorsSheet({ open, onClose, building, floors, onAdded }: {
  open: boolean; onClose: () => void; building: { id: string; clientId: string }; floors: Pick<Floor, 'name' | 'block'>[]; onAdded?: () => void;
}) {
  const toast = useToast();
  const blocks = siteBlocks(floors);
  const [block, setBlock] = useState('');
  const [askBlock, setAskBlock] = useState(false);
  useEffect(() => { if (open) { setBlock(blocks.length === 1 ? blocks[0] : ''); setAskBlock(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [above, setAbove] = useState('10');
  const [basements, setBasements] = useState('0');
  const [busy, setBusy] = useState(false);
  const clamp = (v: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
  const wanted = useMemo(() => floorNames(clamp(basements, 6), clamp(above, 80)), [above, basements]);
  const key = (b: string | null | undefined, n: string) => `${(b ?? '').trim().toLowerCase()}|${n.toLowerCase()}`;
  const have = new Set(floors.map((f) => key(f.block, f.name)));
  const fresh = wanted.filter((f) => !have.has(key(block, f.name)));

  return (
    <Sheet open={open} onClose={onClose} title="Add floors" footer={
      <Button variant="primary" className="flex-1" disabled={busy || !fresh.length} icon={<Layers className="h-4 w-4" />} onClick={async () => {
        setBusy(true);
        try {
          for (const f of fresh) await upsertFloor({ buildingId: building.id, clientId: building.clientId, name: f.name, sortOrder: f.sortOrder, block });
          toast(`${fresh.length} floor${fresh.length > 1 ? 's' : ''} added`); onAdded?.(); onClose();
        } finally { setBusy(false); }
      }}>{fresh.length ? `Add ${fresh.length} floor${fresh.length > 1 ? 's' : ''}` : 'All these floors already exist'}</Button>}>
      {blocks.length > 0 || askBlock
        ? <div className="mb-4"><BlockField value={block} blocks={blocks} onChange={setBlock} /></div>
        : <button type="button" onClick={() => setAskBlock(true)} className="-mt-1 mb-3 text-[14px] font-semibold text-brand-700 hover:underline">This site has more than one building?</button>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Floors above ground" hint="10 gives Ground to 10th Floor"><input id="floors-above" className="input" type="number" inputMode="numeric" min={0} max={80} value={above} onChange={(e) => setAbove(e.target.value)} /></Field>
        <Field label="Basement levels"><input id="floors-basements" className="input" type="number" inputMode="numeric" min={0} max={6} value={basements} onChange={(e) => setBasements(e.target.value)} /></Field>
      </div>
      <div className="mt-4 text-xs text-slate-500">Will add{block.trim() ? ` to ${blockLabel(block)}` : ''}:</div>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {fresh.slice(0, 14).map((f) => <span key={f.name} className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{f.name}</span>)}
        {fresh.length > 14 && <span className="px-1 py-1 text-xs text-slate-500">+ {fresh.length - 14} more</span>}
      </div>
      <p className="mt-4 text-xs text-slate-500">Rename or delete any floor afterwards. Floors that already exist are left alone.</p>
    </Sheet>
  );
}

/** Which building of the site the floor is in. Optional: leave empty when the site is one building. */
export function BlockField({ value, blocks, onChange }: { value: string; blocks: string[]; onChange: (v: string) => void }) {
  const typed = value.trim() && !blocks.some((b) => b.toLowerCase() === value.trim().toLowerCase());
  return (
    <Field label="Building" group hint="Only if the site has more than one building, e.g. A and B, or Tower 1. Leave as One building otherwise.">
      <div className="mb-2 flex flex-wrap gap-2" data-blocks>
        {[{ v: '', l: 'One building' }, ...blocks.map((b) => ({ v: b, l: blockLabel(b) }))].map(({ v, l }) => (
          <button key={v || 'none'} type="button" onClick={() => onChange(v)} aria-pressed={value.trim().toLowerCase() === v.toLowerCase()}
            className={cx('h-9 rounded-full px-3.5 text-[14px] font-semibold ring-1 ring-inset transition active:scale-95',
              value.trim().toLowerCase() === v.toLowerCase() ? 'bg-ink-950 text-white ring-ink-950' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300')}>{l}</button>
        ))}
      </div>
      <input className="input" aria-label="Building name" placeholder={blocks.length ? 'Or type another, e.g. C or Tower 2' : 'e.g. A, B or Tower 1'}
        value={typed ? value : ''} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/**
 * The buildings of one site (Paradigm A and B, NKP 1 and 2): add one with its floors, or rename one.
 * A building is the name its floors carry, so renaming updates every floor of it.
 */
export function BuildingsSheet({ open, onClose, site, floors, assets }: {
  open: boolean; onClose: () => void; site: { id: string; clientId: string; name: string };
  floors: Floor[]; assets: { floorId: string | null }[];
}) {
  const toast = useToast();
  const blocks = siteBlocks(floors);
  const loose = floors.filter((f) => !(f.block ?? '').trim());
  const groups = [...blocks, ...(loose.length ? [''] : [])];
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [above, setAbove] = useState('10');
  const [basements, setBasements] = useState('0');
  const [busy, setBusy] = useState(false);
  const clamp = (v: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

  const floorsOf = (b: string) => floors.filter((f) => (f.block ?? '').trim().toLowerCase() === b.toLowerCase());
  const unitsOf = (b: string) => { const ids = new Set(floorsOf(b).map((f) => f.id)); return assets.filter((a) => a.floorId && ids.has(a.floorId)).length; };

  const rename = async (from: string) => {
    const to = newName.trim();
    if (!to) return;
    setBusy(true);
    try {
      const fl = floorsOf(from);
      for (const f of fl) await upsertFloor({ ...f, block: to });
      toast(from ? `${blockLabel(from)} is now ${blockLabel(to)}` : `${fl.length} floors are now in ${blockLabel(to)}`);
      setRenaming(null); setNewName('');
    } finally { setBusy(false); }
  };
  const add = async () => {
    const b = name.trim();
    if (!b) return;
    setBusy(true);
    try {
      const have = new Set(floorsOf(b).map((f) => f.name.toLowerCase()));
      const fresh = floorNames(clamp(basements, 6), clamp(above, 80)).filter((f) => !have.has(f.name.toLowerCase()));
      for (const f of fresh) await upsertFloor({ buildingId: site.id, clientId: site.clientId, name: f.name, sortOrder: f.sortOrder, block: b });
      toast(`${blockLabel(b)} added with ${fresh.length} floor${fresh.length === 1 ? '' : 's'}`);
      setAdding(false); setName('');
    } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Buildings" footer={adding
      ? <><Button variant="ghost" onClick={() => setAdding(false)}>Back</Button><Button variant="primary" className="flex-1" disabled={busy || !name.trim()} icon={<Check className="h-4 w-4" />} onClick={add}>Add {name.trim() ? blockLabel(name) : 'building'}</Button></>
      : <Button variant="primary" className="flex-1" icon={<Plus className="h-5 w-5" />} onClick={() => { setAdding(true); setName(''); }}>Add a building</Button>}>
      <div className="-mt-1 mb-4 text-[15px] text-slate-500">{site.name} · {blocks.length ? `${blocks.length} building${blocks.length === 1 ? '' : 's'}` : 'one building so far'}</div>
      {adding ? (
        <div className="space-y-4" data-add-building>
          <Field label="Building name" hint="A, B, 1, 2 show as Building A, Building 2. Or type a full name, e.g. Tower 2, Paradigm B.">
            <input autoFocus className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. A" aria-label="Building name" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Floors above ground" hint="10 gives Ground to 10th Floor"><input className="input" type="number" inputMode="numeric" min={0} max={80} value={above} onChange={(e) => setAbove(e.target.value)} aria-label="Floors above ground" /></Field>
            <Field label="Basement levels"><input className="input" type="number" inputMode="numeric" min={0} max={6} value={basements} onChange={(e) => setBasements(e.target.value)} aria-label="Basement levels" /></Field>
          </div>
        </div>
      ) : groups.length === 0 ? (
        <p className="rounded-[14px] bg-slate-500/[.07] p-4 text-[15px] text-slate-600">No floors yet. Add the first building with its floors, e.g. <b>A</b> with Ground to 10th.</p>
      ) : (
        <div className="card divide-y overflow-hidden !shadow-[0_0_0_0.5px_rgb(0_0_0/0.08)]" data-buildings>
          {groups.map((g) => (
            <div key={g || 'none'} className="px-4 py-3">
              {renaming === g ? (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); rename(g); }}>
                  <input autoFocus className="input min-w-0 flex-1" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={g ? 'New name' : 'Name, e.g. A or Building 1'} aria-label="New building name" />
                  <Button type="submit" variant="primary" disabled={busy || !newName.trim()}>Save</Button>
                  <Button variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
                </form>
              ) : (
                <div className="flex items-center gap-3">
                  <span className={cx('grid h-10 w-10 shrink-0 place-items-center rounded-[12px]', g ? 'bg-brand-50 text-brand-600' : 'bg-slate-500/[.08] text-slate-500')}><Building2 className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[16px] font-semibold">{g ? blockLabel(g) : 'Floors with no building name'}</div>
                    <div className="text-[14px] text-slate-500">{floorsOf(g).length} floors · {unitsOf(g)} units</div>
                  </div>
                  <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => { setRenaming(g); setNewName(g); }}>{g ? 'Rename' : 'Name it'}</Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!adding && <p className="mt-4 text-[13px] text-slate-500">Then put each unit on its floor: Edit on the unit, or Select several units on the site page and Move.</p>}
    </Sheet>
  );
}

/** "6", "6th", "g", "ground", "b2", "terrace" → the floor name the app uses and its order. */
export function normalizeFloor(input: string): { name: string; sortOrder: number } | null {
  const t = input.trim().replace(/\s+/g, ' ');
  if (!t) return null;
  if (/^(g|gf|ground|ground floor|lobby)$/i.test(t)) return { name: 'Ground Floor', sortOrder: 0 };
  const base = t.match(/^(?:b|basement|lb|lower basement)\s*-?\s*(\d{1,2})$/i);
  if (base) return { name: `Basement ${Number(base[1])}`, sortOrder: -Number(base[1]) };
  const num = t.match(/^(?:l|level|floor)?\s*-?\s*(\d{1,3})(?:st|nd|rd|th)?(?:\s*floor)?$/i);
  if (num) { const n = Number(num[1]); return n === 0 ? { name: 'Ground Floor', sortOrder: 0 } : { name: `${ordinal(n)} Floor`, sortOrder: n }; }
  if (/terrace|roof/i.test(t)) return { name: t[0].toUpperCase() + t.slice(1), sortOrder: 999 };
  return { name: t[0].toUpperCase() + t.slice(1), sortOrder: Number(t.match(/\d+/)?.[0] ?? 500) };
}

/**
 * Where this unit is: tap or type the building, tap or type the floor. Nothing to set up first:
 * a building or floor that does not exist yet is created on the spot.
 */
export function UnitPlace({ site, floors, floorId, onPick }: {
  site: { id: string; clientId: string }; floors: Floor[]; floorId: string | null;
  onPick: (floor: Pick<Floor, 'id' | 'name' | 'block'>) => void | Promise<void>;
}) {
  const current = floors.find((f) => f.id === floorId);
  const blocks = siteBlocks(floors);
  const [blk, setBlk] = useState((current?.block ?? '').trim());
  const [newBlk, setNewBlk] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (current) setBlk((current.block ?? '').trim()); }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const inBlock = floors.filter((f) => (f.block ?? '').trim().toLowerCase() === blk.toLowerCase()).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const pick = async (f: Pick<Floor, 'id' | 'name' | 'block'>) => { setBusy(true); try { await onPick(f); } finally { setBusy(false); } };
  const addFloor = async () => {
    const n = normalizeFloor(typed);
    if (!n) return;
    const have = inBlock.find((f) => f.name.toLowerCase() === n.name.toLowerCase());
    if (have) { await pick(have); setTyped(''); return; }
    setBusy(true);
    try {
      const id = await upsertFloor({ buildingId: site.id, clientId: site.clientId, name: n.name, sortOrder: n.sortOrder, block: blk || null });
      await onPick({ id, name: n.name, block: blk || null });
      setTyped('');
    } finally { setBusy(false); }
  };
  const chip = (on: boolean) => cx('h-9 shrink-0 rounded-full px-3.5 text-[14px] font-semibold ring-1 ring-inset transition active:scale-95',
    on ? 'bg-ink-950 text-white ring-ink-950' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300');
  const preview = normalizeFloor(typed);

  return (
    <div className="space-y-3" data-unit-place>
      <div>
        <div className="mb-1.5 text-[13px] font-semibold text-slate-500">Building</div>
        <div className="flex flex-wrap items-center gap-2" data-place-blocks>
          {(blocks.length ? blocks : []).map((b) => <button key={b} type="button" className={chip(blk.toLowerCase() === b.toLowerCase())} onClick={() => { setBlk(b); setNewBlk(null); }}>{blockLabel(b)}</button>)}
          {blocks.length > 0 && floors.some((f) => !(f.block ?? '').trim()) && <button type="button" className={chip(!blk)} onClick={() => setBlk('')}>No building name</button>}
          {!blocks.length && newBlk === null && <span className="text-[14px] text-slate-500">One building</span>}
          {newBlk === null ? (
            <button type="button" onClick={() => setNewBlk('')} className="h-9 shrink-0 rounded-full px-3.5 text-[14px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50">
              <Plus className="-mt-0.5 mr-1 inline h-4 w-4" />{blocks.length ? 'Another building' : 'Add building (A, B…)'}</button>
          ) : (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (newBlk.trim()) { setBlk(newBlk.trim()); setNewBlk(null); } }}>
              <input autoFocus className="input !h-9 w-40 !py-0" value={newBlk} onChange={(e) => setNewBlk(e.target.value)} placeholder="e.g. A or Tower 2" aria-label="New building" />
              <Button size="sm" type="submit" variant="primary" disabled={!newBlk.trim()}>OK</Button>
            </form>
          )}
        </div>
        {blk && !blocks.some((b) => b.toLowerCase() === blk.toLowerCase()) && <div className="mt-1.5 text-[13px] text-brand-700">{blockLabel(blk)} is new: type its floor below to add it.</div>}
      </div>
      <div>
        <div className="mb-1.5 text-[13px] font-semibold text-slate-500">Floor{blk ? ` in ${blockLabel(blk)}` : ''}</div>
        {inBlock.length > 0 && (
          <div className="scrollbar-none -mx-1 mb-2 flex gap-2 overflow-x-auto px-1 pb-0.5" data-place-floors>
            {inBlock.map((f) => <button key={f.id} type="button" disabled={busy} className={chip(f.id === floorId)} onClick={() => pick(f)}>{f.name}</button>)}
          </div>
        )}
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); addFloor(); }}>
          <input className="input min-w-0 flex-1" value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="text" aria-label="Type the floor"
            placeholder={inBlock.length ? 'Other floor: 6, G, B1' : 'Floor: 6, G (ground), B1'} />
          <Button type="submit" variant="primary" disabled={busy || !preview}>{preview ? `Set ${preview.name}` : 'Set'}</Button>
        </form>
      </div>
    </div>
  );
}

