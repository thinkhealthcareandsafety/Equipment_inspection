/**
 * How Sumit inspects a site on his phone, in order:
 *   1. Where are you?  building (if the site has several) and floor
 *   2. What are you inspecting?  the products, with how many are still to do
 * then he taps a unit. A unit with no floor yet gets the floor he is on.
 */
import { Plus, X } from 'lucide-react';
import { blockLabel, EQUIPMENT_LABELS, floorLabel, needsInspection, siteBlocks, type Asset, type EquipmentType, type Floor } from '@think/shared';
import { cx, EquipmentAvatar } from './ui.tsx';

const ORDER: EquipmentType[] = ['wheelchair', 'scoop_stretcher', 'folding_stretcher'];
const SHORT: Record<EquipmentType, string> = { wheelchair: 'Wheelchair', scoop_stretcher: 'Scoop stretcher', folding_stretcher: 'Folding stretcher' } as Record<EquipmentType, string>;

export function SiteWalk({ floors, assets, here, onHere, block, onBlock, type, onType, onStart, onAddFloor, canEdit }: {
  floors: Floor[]; assets: Asset[];
  here: string; onHere: (floorId: string) => void;
  block: string; onBlock: (b: string) => void;
  type: EquipmentType | ''; onType: (t: EquipmentType | '') => void; onStart: (t: EquipmentType) => void;
  onAddFloor: (block: string) => void; canEdit: boolean;
}) {
  const blocks = siteBlocks(floors);
  const loose = floors.some((f) => !(f.block ?? '').trim());
  const inBlock = floors.filter((f) => (f.block ?? '').trim().toLowerCase() === block.toLowerCase())
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const hereFloor = floors.find((f) => f.id === here);
  const types = ORDER.filter((t) => assets.some((a) => a.equipmentType === t));
  const chip = (on: boolean) => cx('h-10 shrink-0 rounded-full px-4 text-[15px] font-semibold ring-1 ring-inset transition active:scale-95',
    on ? 'bg-ink-950 text-white ring-ink-950' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300');
  const step = (n: number, label: string) => (
    <div className="mb-2.5 flex items-center gap-2 text-[15px] font-semibold text-slate-900">
      <span className="grid h-6 w-6 place-items-center rounded-full bg-brand-600 text-[13px] font-bold text-white">{n}</span>{label}
    </div>
  );

  return (
    <section data-walk className="card mb-4 overflow-hidden">
      <div className="p-4 sm:p-5">
        {step(1, 'Where are you?')}
        {blocks.length > 0 && (
          <div className="scrollbar-none -mx-4 mb-2 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0" data-walk-blocks>
            {blocks.map((b) => <button key={b} type="button" className={chip(block.toLowerCase() === b.toLowerCase())} onClick={() => onBlock(b)}>{blockLabel(b)}</button>)}
            {loose && <button type="button" className={chip(!block)} onClick={() => onBlock('')}>No building name</button>}
          </div>
        )}
        <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:px-0" data-walk-floors>
          {inBlock.map((f) => <button key={f.id} type="button" className={chip(f.id === here)} onClick={() => onHere(f.id === here ? '' : f.id)}>{f.name.replace(/ Floor$/, '')}</button>)}
          {canEdit && (
            <button type="button" onClick={() => onAddFloor(block)} data-walk-add-floor
              className="flex h-10 shrink-0 items-center gap-1 rounded-full px-4 text-[15px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50">
              <Plus className="h-4 w-4" />{inBlock.length ? 'Floor' : 'Add your floor'}
            </button>
          )}
        </div>
        {hereFloor ? (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[12px] bg-brand-50 px-3 py-2 text-[14px] text-brand-900">
            <span>On <b>{floorLabel(hereFloor)}</b>. Units without a floor get this one.</span>
            <button type="button" onClick={() => onHere('')} aria-label="Clear floor" className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-brand-700 hover:bg-brand-500/10"><X className="h-4 w-4" /></button>
          </div>
        ) : (
          <div className="mt-2 text-[13px] text-slate-500">{inBlock.length ? 'Tap your floor.' : 'Add the floor you are on.'} You can skip this.</div>
        )}
      </div>
      {types.length > 0 && (
        <div className="border-t-[0.5px] border-black/[.08] p-4 sm:p-5">
          {step(2, 'What are you inspecting?')}
          <p className="-mt-1 mb-2.5 text-[13px] text-slate-500">Tap one to start the next unit. Or pick a unit from the list below.</p>
          <div className={cx('grid gap-2', types.length === 3 ? 'grid-cols-3' : 'grid-cols-2')} data-walk-types>
            {types.map((t) => {
              const all = assets.filter((a) => a.equipmentType === t);
              const todo = all.filter((a) => needsInspection(a)).length;
              const on = type === t;
              return (
                <button key={t} type="button" onClick={() => (todo ? onStart(t) : onType(on ? '' : t))} aria-pressed={on} data-start-type={t}
                  className={cx('flex flex-col items-center gap-1 rounded-[16px] px-1.5 pb-2.5 pt-2 text-center ring-1 ring-inset transition active:scale-[.98]',
                    on ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-white ring-slate-200 hover:ring-slate-300')}>
                  <EquipmentAvatar type={t} size={46} />
                  <span className="text-[13.5px] font-semibold leading-tight">{SHORT[t] ?? EQUIPMENT_LABELS[t]}</span>
                  <span className={cx('text-[12.5px] font-medium', todo ? 'text-brand-700' : 'text-emerald-600')}>{todo ? `${todo} to do` : 'All done'} <span className="text-slate-400">· {all.length}</span></span>
                  {todo > 0 && <span className="mt-0.5 rounded-full bg-brand-600 px-2.5 py-0.5 text-[12px] font-semibold text-white">Start</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
