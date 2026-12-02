/**
 * The per-site Equipment Inspection Report (Sumit, 21 Nov 2026): what was inspected at a site this quarter, how many
 * passed / failed per product, every failed unit with the reason and the action, and a summary of what is needed
 * (new unit, new tyre, belts…). Pure data here; the PDF is drawn on the device (client/src/lib/siteReportPdf.ts).
 */
import { deriveResult } from './rules.ts';
import { productKeys, productLabel } from './products.ts';

const n_belts = (n: number) => (n > 1 ? ` (${n} belts)` : '');
import { blockLabel } from './floors.ts';
import type { ChecklistTemplate } from './templates.ts';
import { EQUIPMENT_LABELS, type Asset, type Building, type EquipmentType, type Floor, type Inspection } from './types.ts';

/** What a failed unit needs. One unit can need several parts; "new unit" replaces everything else. */
export type Need = 'new_unit' | 'tyre' | 'air' | 'brakes' | 'belts' | 'rests' | 'anti_tipper' | 'bearing' | 'locks' | 'grease' | 'repair';
export const NEED_LABELS: Record<Need, string> = {
  new_unit: 'Needs new unit', tyre: 'Replace tyre', air: 'Fill air in tyres', brakes: 'Service brakes', belts: 'Fit new belts',
  rests: 'Replace armrests / footrests', anti_tipper: 'Fit anti-tipper wheel', bearing: 'Repair wheel bearing / axle',
  locks: 'Repair locks / hinges', grease: 'Oil and grease', repair: 'Repair',
};

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/** Reads what a failed inspection needs from the inspector's words (and the check names when the words say nothing). */
export function repairNeeds(t: ChecklistTemplate, insp: Pick<Inspection, 'checks' | 'result'>, type: EquipmentType): { needs: Need[]; belts: number } {
  const failed = insp.checks.filter((c) => c.status === 'F');
  const words = [...failed.map((c) => c.remark.replace(/not fit for use\.?/i, '')), insp.result.overallReason ?? '', insp.result.correctiveAction ?? ''].join(' | ').toLowerCase();
  const has = (re: RegExp) => re.test(words);
  const stretcher = type !== 'wheelchair';
  // Half or more of the checks failed: not worth repairing.
  if (failed.length >= 5) return { needs: ['new_unit'], belts: 0 };
  if (has(/replace(ment)? (of )?(the )?(whole |entire )?(unit|wheelchair|stretcher|chair)|needs? (a )?new (unit|wheelchair|stretcher)|beyond repair|very old|verge to break|old and|condemn|scrap|not repairable|(broken|cracked|bent) frame|frame (is )?(broken|cracked|bent)/)
    || (stretcher && has(/\block(s)? (is |are )?(not working|broken|damaged|faulty)|(broken|damaged|faulty) lock\b/))) return { needs: ['new_unit'], belts: 0 };
  const needs = new Set<Need>();
  let belts = 0;
  if (has(/punctur|burst|no air|tyre (is )?(unfit|damaged|worn|torn)|incorrect tyre|replace(d)? (the )?tyre/)) needs.add('tyre');
  else if (has(/low (tyre )?pressure|tyre pressure|calibrat|air/)) needs.add('air');
  if (has(/brake|braking|unable to stop|stop/)) needs.add('brakes');
  if (has(/belt|strap|restraint|harness/)) {
    needs.add('belts');
    const m = words.match(/(\d+|one|two|three|four|five|six) (straps?|belts?) (is |are )?missing/);
    belts = m ? Number(m[1]) || WORDS[m[1]] || 1 : 1;
  }
  if (has(/footrest|armrest|leg support/)) needs.add('rests');
  if (has(/anti-?tipper/)) needs.add('anti_tipper');
  if (has(/bearing|axle/)) needs.add('bearing');
  if (has(/hinge|pin|latch|catch|lock/) && !needs.has('brakes')) needs.add('locks');
  if (has(/grease|greasing|oil|lubric/)) needs.add('grease');
  if (!needs.size) {
    // Nothing recognised in the words: fall back to the names of the failed checks.
    const names = failed.map((c) => t.checks.find((i) => i.no === c.no)?.label ?? '').join(' | ').toLowerCase();
    if (/tyre|wheel(?! lock)|castor/.test(names)) needs.add('tyre');
    if (/brake|wheel lock|braking/.test(names)) needs.add('brakes');
    if (/restraint|strap|belt/.test(names)) { needs.add('belts'); belts = 1; }
    if (/hinge|latch|lock|pin|catch/.test(names) && !needs.has('brakes')) needs.add('locks');
    if (!needs.size) needs.add('repair');
  }
  return { needs: [...needs], belts };
}

export interface SiteReportRow {
  tag: string; type: EquipmentType; building: string; floor: string; reason: string; action: string; needs: Need[]; belts: number;
  airFilled: boolean;
  /** "Building 1 · 12th Floor", or "Location not recorded". */
  location: string;
  /** Each failed check in plain words: the part, and what the inspector wrote (shown once when it repeats). */
  checks: { part: string; remark: string }[];
  /** "Vissco Superio" etc., and the keys to find its photo (see products.ts). */
  product: string; photoKeys: string[];
}

/** One line of the action plan: what to do, on how many units of which type. */
export interface ActionLine { need: Need; label: string; units: number; byType: Partial<Record<EquipmentType, number>>; belts: number }
export interface SiteReport {
  site: string; city: string; address: string; client: string;
  dates: string[]; doneBy: string[]; generatedOn: string;
  total: number; inspected: number; passed: number; failed: number; notInspected: number;
  byType: { type: EquipmentType; label: string; total: number; inspected: number; passed: number; failed: number;
    needs: Partial<Record<Need, number>>; belts: number;
    /** The site's most common product of this type: its photo keys and name (e.g. "Vissco Superio"). */
    photoKeys: string[]; product: string }[];
  failedRows: SiteReportRow[];
  airFilled: number;
  /** Everything to do across the site, biggest first ("Needs new unit" always first). */
  actionPlan: ActionLine[];
  /** Units listed for the site but not there on the day (not counted as due or missed). */
  notOnSite: { tag: string; type: string; place: string }[];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** The month(s) a site was inspected, for report and certificate headings: "November 2026", or "October – November 2026". */
export function inspectionMonths(dates: string[]): string {
  if (!dates.length) return '';
  const label = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
  const a = label(dates[0]), b = label(dates[dates.length - 1]);
  if (a === b) return a;
  return dates[0].slice(0, 4) === dates[dates.length - 1].slice(0, 4) ? `${a.split(' ')[0]} – ${b}` : `${a} – ${b}`;
}

/** Sites where tyre air was NOT filled on the visit (Sumit, 23 Nov 2026). Their Vissco wheelchairs get "Fill air in tyres" as an action instead. */
export const AIR_NOT_FILLED = ['NKP'];

/** Rewrites a report for a site where air was not filled: no "air filled" claims, and filling air becomes an action. */
export function markAirNotFilled(r: SiteReport): SiteReport {
  const n = r.airFilled;
  if (!n) return r;
  const failedRows = r.failedRows.map((u) => !u.airFilled ? u : {
    ...u, airFilled: false, needs: u.needs.includes('air') ? u.needs : ['air' as Need, ...u.needs],
    action: `${NEED_LABELS.air}; ${u.action.replace(/^Air filled to optimum range\.\s*/, '')}`,
  });
  const actionPlan = r.actionPlan.some((a) => a.need === 'air') ? r.actionPlan
    : [...r.actionPlan, { need: 'air' as Need, label: NEED_LABELS.air, units: n, byType: { wheelchair: n }, belts: 0 }];
  return { ...r, airFilled: 0, failedRows, actionPlan };
}

/** The part of the unit a check is about, in two or three words. */
export function partName(label: string): string {
  const l = label.toLowerCase();
  const map: [RegExp, string][] = [
    [/wheel locks?|brake/, 'Brakes / wheel locks'], [/tyre|castor|rear wheels|wheels?\b/, 'Wheels & tyres'],
    [/restraint|strap|belt|harness/, 'Belts / restraints'], [/armrest|footrest|leg support/, 'Armrests & footrests'],
    [/fabric|cushion|seat|backrest|canvas|bed/, 'Seat & fabric'], [/fold|unfold|hinge|pivot/, 'Folding & hinges'],
    [/head and foot|joining/, 'Joining mechanism'], [/length/, 'Length adjustment'],
    [/lock|pin|catch|latch|release|spreader|brace/, 'Locks & pins'], [/stabil|manoeuvr/, 'Stability'],
    [/frame|cross-brac|pole|side rail/, 'Frame'], [/handle|grip/, 'Handles'], [/functional test|movement|braking during/, 'Function test'],
    [/label|marking|id/, 'Labels'], [/clean/, 'Cleanliness'],
  ];
  return map.find(([re]) => re.test(l))?.[1] ?? label.split(/[,:(]/)[0].trim();
}

const isVissco = (a: Pick<Asset, 'manufacturer' | 'model'>) => /vissco/i.test(a.manufacturer ?? '') || /superio|imperio/i.test(a.model ?? '');

/** Collects one site's report from its units and their signed inspections in the period. */
export function buildSiteReport(o: {
  building: Building; client?: { name: string } | null; floors: Floor[]; assets: Asset[]; inspections: Inspection[];
  templates: Record<string, ChecklistTemplate>; from: string; to: string; doneBy?: string[]; today: string;
}): SiteReport {
  const floorById = new Map(o.floors.map((f) => [f.id, f]));
  const notOnSite = o.assets.filter((a) => a.buildingId === o.building.id && a.status === 'not_on_site')
    .map((a) => ({ tag: a.assetTag, type: EQUIPMENT_LABELS[a.equipmentType], place: a.floorId && floorById.get(a.floorId) ? floorById.get(a.floorId)!.name : '' }));
  const units = o.assets.filter((a) => a.buildingId === o.building.id && a.status !== 'removed' && a.status !== 'not_on_site');
  // The latest signed inspection of each unit in the period.
  const latest = new Map<string, Inspection>();
  for (const i of o.inspections) {
    const d = i.header.inspectionDate;
    if (i.buildingId !== o.building.id || i.status !== 'finalized' || !d || d < o.from || d > o.to) continue;
    const had = latest.get(i.assetId);
    if (!had || (had.header.inspectionDate ?? '') < d || ((had.header.inspectionDate ?? '') === d && had.updatedAt < i.updatedAt)) latest.set(i.assetId, i);
  }
  const types: EquipmentType[] = ['wheelchair', 'scoop_stretcher', 'folding_stretcher'];
  const byType = types.map((type) => ({ type, label: EQUIPMENT_LABELS[type], total: 0, inspected: 0, passed: 0, failed: 0, needs: {} as Partial<Record<Need, number>>, belts: 0, photoKeys: [] as string[], product: '' }));
  const prodCount = new Map<string, { n: number; keys: string[]; label: string; type: EquipmentType }>();
  const rows: SiteReportRow[] = [];
  let airFilled = 0;
  for (const a of units) {
    const row = byType.find((r) => r.type === a.equipmentType);
    if (!row) continue;
    row.total++;
    { const keys = productKeys(a); const id = `${a.equipmentType}|${keys.join(',')}`; const e = prodCount.get(id) ?? { n: 0, keys, label: productLabel(a), type: a.equipmentType }; e.n++; prodCount.set(id, e); }
    const insp = latest.get(a.id);
    if (!insp) continue;
    row.inspected++;
    const t = o.templates[insp.templateId] ?? o.templates[a.equipmentType];
    const d = t ? deriveResult(t, insp.checks, insp.functionalTest) : null;
    const fail = insp.result.overall ? insp.result.overall === 'fail' : !!d?.outOfService;
    const vissco = a.equipmentType === 'wheelchair' && isVissco(a);
    if (vissco) airFilled++;
    if (!fail) { row.passed++; continue; }
    row.failed++;
    const got = t ? repairNeeds(t, insp, a.equipmentType) : { needs: ['repair' as Need], belts: 0 };
    const needs = vissco ? got.needs.filter((n) => n !== 'air') : got.needs;
    const belts = got.belts;
    if (!needs.length) needs.push('repair');
    for (const n of needs) row.needs[n] = (row.needs[n] ?? 0) + 1;
    row.belts += belts;
    const failed = insp.checks.filter((c) => c.status === 'F');
    const remarks = [...new Set(failed.map((c) => c.remark.replace(/not fit for use\.?\s*corrective action:.*$/i, '').replace(/not fit for use\.?/i, '').trim()).filter(Boolean))];
    const reason = (remarks.length ? remarks.join('; ') : insp.result.overallReason?.trim()
      || failed.map((c) => t?.checks.find((i) => i.no === c.no)?.label ?? `Check ${c.no}`).join('; ')) || 'Marked not fit for use';
    const f = a.floorId ? floorById.get(a.floorId) : undefined;
    const seen = new Set<string>();
    const checks = failed.map((c) => {
      const label = t?.checks.find((i) => i.no === c.no)?.label ?? `Check ${c.no}`;
      let remark = c.remark.replace(/not fit for use\.?\s*corrective action:.*$/i, '').replace(/not fit for use\.?/i, '').trim();
      if (seen.has(remark.toLowerCase())) remark = ''; else if (remark) seen.add(remark.toLowerCase());
      return { part: partName(label), remark };
    }).filter((c, i, all) => c.remark || all.findIndex((x) => x.part === c.part) === i);
    if (!checks.length) checks.push({ part: 'Overall', remark: insp.result.overallReason?.trim() || 'Marked not fit for use' });
    const own = insp.result.correctiveAction?.trim();
    const action = needs.includes('new_unit') ? 'Needs new unit (replace)'
      : `${vissco ? 'Air filled to optimum range. ' : ''}${own || needs.map((n, i) => (i ? NEED_LABELS[n].toLowerCase() : NEED_LABELS[n])).join('; ')}${n_belts(belts)}. Re-inspect after repair.`;
    rows.push({ tag: a.assetTag, type: a.equipmentType, building: f?.block ? blockLabel(f.block) : '—', floor: f?.name ?? '—',
      location: f ? [f.block ? blockLabel(f.block) : '', f.name].filter(Boolean).join(' · ') : 'Location not recorded',
      checks, product: productLabel(a), photoKeys: productKeys(a),
      reason: reason.length > 160 ? `${reason.slice(0, 157)}…` : reason,
      action,
      needs, belts, airFilled: vissco });
  }
  rows.sort((x, y) => x.type.localeCompare(y.type) || x.tag.localeCompare(y.tag, undefined, { numeric: true }));
  const plan = new Map<Need, ActionLine>();
  for (const r of rows) for (const n of r.needs) {
    const line = plan.get(n) ?? { need: n, label: NEED_LABELS[n], units: 0, byType: {}, belts: 0 };
    line.units++; line.byType[r.type] = (line.byType[r.type] ?? 0) + 1; if (n === 'belts') line.belts += Math.max(1, r.belts);
    plan.set(n, line);
  }
  const actionPlan = [...plan.values()].sort((x, y) => Number(y.need === 'new_unit') - Number(x.need === 'new_unit') || y.units - x.units);
  for (const row of byType) {
    const top = [...prodCount.values()].filter((e) => e.type === row.type).sort((a, b) => b.n - a.n)[0];
    if (top) { row.photoKeys = top.keys; row.product = row.type === 'wheelchair' && /^vissco$/i.test(top.label) ? 'Vissco Superio' : top.label; }
  }
  const inspected = byType.reduce((n, r) => n + r.inspected, 0);
  const passed = byType.reduce((n, r) => n + r.passed, 0);
  const dates = [...new Set([...latest.values()].map((i) => i.header.inspectionDate!))].sort();
  const techs = [...new Set([...latest.values()].flatMap((i) => (i.header.technician ?? '').split(/\s*,\s*/)).map((t) => t.trim()).filter(Boolean))];
  return {
    site: o.building.name, city: o.building.city, address: o.building.address ?? '', client: o.client?.name ?? '',
    dates, doneBy: o.doneBy?.length ? o.doneBy : techs, generatedOn: o.today,
    total: units.length, inspected, passed, failed: inspected - passed, notInspected: units.length - inspected,
    byType: byType.filter((r) => r.total > 0), failedRows: rows, airFilled, notOnSite, actionPlan,
  };
}
