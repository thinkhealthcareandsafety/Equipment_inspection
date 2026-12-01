import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Archive, CalendarCheck2, CalendarPlus, ChevronDown, Clock, List, Map as MapIcon, MapPin } from 'lucide-react';
import { dayLabel, distanceKm, pinOf, quarterLabel, quarterOf, type Visit, peopleLabel } from '@think/shared';
import { fmtKm, useMyFix } from '../lib/nearMe.ts';
import type { MapSite } from '../components/SitesMap.tsx';
import { useAllData } from '../lib/hooks.ts';
import { nextVisit, ScheduleSheet } from '../components/Plan.tsx';
import { buildReport, EMPTY_FILTERS } from '../lib/reports.ts';
import { Bar, Card, Chip, cx, Empty, PageHeader, SearchField } from '../components/ui.tsx';
import { Skeleton } from './Dashboard.tsx';
import { recentSites, textMatches } from '../lib/search.ts';

const shortDay = (iso: string) => `${Number(iso.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(iso.slice(5, 7)) - 1]}`;
const SitesMap = lazy(() => import('../components/SitesMap.tsx'));

// Where the list was (city, search, map/list, scroll), so coming back from a site lands in the same place.
const MEMO = 'think.sites.view';
const readMemo = (): { city?: string; view?: string; q?: string; y?: number } => { try { return JSON.parse(sessionStorage.getItem(MEMO) ?? '{}'); } catch { return {}; } };
const writeMemo = (m: object) => { try { sessionStorage.setItem(MEMO, JSON.stringify({ ...readMemo(), ...m })); } catch { /* private mode */ } };

/** Sites as grouped lists, one group per city, like Settings. */
export function Sites() {
  const data = useAllData();
  const [q, setQ] = useState(() => readMemo().q ?? '');
  const [params, setParams] = useSearchParams();
  const [showClosed, setShowClosed] = useState(false);
  // Opened from the menu with no filter: bring back the last city / view.
  useLayoutEffect(() => {
    if ([...params.keys()].length) return;
    const m = readMemo(); const n = new URLSearchParams();
    if (m.city) n.set('city', m.city); if (m.view === 'map') n.set('view', 'map');
    if ([...n.keys()].length) setParams(n, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { writeMemo({ city: params.get('city') ?? '', view: params.get('view') ?? '', q }); }, [params, q]);
  // Scroll: remembered while scrolling, restored once when the list is first drawn.
  const [savedY] = useState(() => readMemo().y ?? 0);
  useEffect(() => {
    let t = 0;
    const on = () => { window.clearTimeout(t); t = window.setTimeout(() => writeMemo({ y: window.scrollY }), 120); };
    window.addEventListener('scroll', on, { passive: true });
    return () => { window.clearTimeout(t); window.removeEventListener('scroll', on); };
  }, []);
  const ready = !!data;
  useEffect(() => { if (ready && savedY) requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, savedY))); }, [ready, savedY]);
  const [plan, setPlan] = useState<string | null>(null);
  const city = params.get('city') ?? '';
  const view = params.get('view') === 'map' ? 'map' : 'list';
  const setParam = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };
  const setCity = (c: string) => setParam('city', c);
  const fix = useMyFix();
  const report = useMemo(() => data && buildReport(data, EMPTY_FILTERS, 'building'), [data]);
  const mapSites = useMemo<MapSite[]>(() => {
    if (!data || !report) return [];
    return report.groups.flatMap((g) => {
      const b = data.buildings.find((x) => x.id === g.key); const pin = pinOf(b?.geo);
      return b && pin ? [{ building: b, ...pin, total: g.assets, todo: g.assets - g.inDate, outOfService: g.outOfService, compliance: g.compliance }] : [];
    });
  }, [data, report]);
  if (!data || !report) return <Skeleton />;
  // Closed sites follow the city chip and the search, like the open ones.
  const closedShown = data.closedBuildings.filter((b) => (!city || b.city === city) && (!q || textMatches(q, b.name, b.city)));
  const kmTo = (id: string) => { const m = mapSites.find((x) => x.building.id === id); return fix && m ? distanceKm(fix, m) : null; };

  const cities = [...new Set(data.buildings.map((b) => b.city))].sort();
  const recent = recentSites().map((id) => report.groups.find((g) => g.key === id)).filter(Boolean) as typeof report.groups;
  const byCity = new Map<string, typeof report.groups>();
  // The days each site was inspected this quarter (signed inspections), oldest first.
  const thisQ = quarterOf();
  const datesBy = new Map<string, string[]>();
  for (const i of data.inspections) {
    const d = i.header.inspectionDate;
    if (i.status !== 'finalized' || !d || d < thisQ.from || d > thisQ.to) continue;
    const list = datesBy.get(i.buildingId) ?? [];
    if (!list.includes(d)) list.push(d);
    datesBy.set(i.buildingId, list);
  }
  for (const l of datesBy.values()) l.sort();
  for (const g of report.groups) {
    if (city && g.sub !== city) continue;
    if (q && !textMatches(q, g.label, g.sub)) continue;
    byCity.set(g.sub, [...(byCity.get(g.sub) ?? []), g]);
  }
  // Sites with units still to inspect first (A to Z), then finished sites by the day they were inspected, oldest first.
  const lastDay = (key: string) => datesBy.get(key)?.at(-1) ?? '';
  for (const list of byCity.values()) list.sort((a, b) => {
    const la = a.assets - a.inDate, lb = b.assets - b.inDate;
    if (!la !== !lb) return la ? -1 : 1;
    if (la) return a.label.localeCompare(b.label);
    return lastDay(a.key).localeCompare(lastDay(b.key)) || a.label.localeCompare(b.label);
  });

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader title="Sites" subtitle={`Pick a site, then tap a unit to inspect it. ${quarterLabel(quarterOf())}.`} />
      <div className="flex items-center gap-2">
        <SearchField id="site-list-search" className="min-w-0 flex-1 sm:max-w-md sm:flex-none" value={q} onChange={setQ} placeholder="Search a site or city" />
        <div className="flex shrink-0 rounded-full bg-black/[.06] p-[3px]" role="group" aria-label="Show sites as">
          {([['list', List, 'List'], ['map', MapIcon, 'Map']] as const).map(([v, Icon, label]) => (
            <button key={v} type="button" data-view={v} aria-pressed={view === v} onClick={() => setParam('view', v === 'map' ? 'map' : '')}
              className={cx('flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[14.5px] font-semibold transition', view === v ? 'bg-white text-slate-900 shadow-[0_1px_3px_rgb(0_0_0/0.12)]' : 'text-slate-500')}>
              <Icon className="h-4 w-4" />{label}
            </button>
          ))}
        </div>
      </div>
      <div className="scrollbar-none -mx-4 mb-6 mt-3 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <Chip active={!city} onClick={() => setCity('')}>All cities</Chip>
        {cities.map((c) => <Chip key={c} active={city === c} onClick={() => setCity(c)}>{c}</Chip>)}
      </div>

      {view === 'map' && (() => {
        const shown = mapSites.filter((m) => (!city || m.building.city === city) && (!q || textMatches(q, m.building.name, m.building.city)));
        const missing = report.groups.filter((g) => (!city || g.sub === city) && (!q || textMatches(q, g.label, g.sub)) && !mapSites.some((m) => m.building.id === g.key));
        return (
          <section className="mb-7">
            <Suspense fallback={<div className="h-[62dvh] min-h-[380px] animate-pulse rounded-[22px] bg-black/[.05] sm:h-[68dvh]" />}>
              <SitesMap sites={shown} focusKey={`${city}|${q}|${shown.length}`} />
            </Suspense>
            {missing.length > 0 && (
              <p className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 px-1 text-[13.5px] text-slate-500" data-no-pin>
                <MapPin className="h-4 w-4" />Not on the map yet:
                {missing.map((g, i) => <Link key={g.key} to={`/sites/${g.key}`} className="font-semibold text-brand-700 hover:underline">{g.label}{i < missing.length - 1 ? ',' : ''}</Link>)}
                <span>· open the site to add its location</span>
              </p>
            )}
          </section>
        );
      })()}

      {view === 'list' && !q && !city && recent.length > 0 && (
        <section className="mb-7">
          <div className="caption flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />Recently opened</div>
          <Card className="divide-y overflow-hidden">
            {recent.map((g) => <SiteRow key={g.key} g={g} showCity km={kmTo(g.key)} dates={datesBy.get(g.key)} visit={nextVisit(data.visits, g.key)} onPlan={() => setPlan(g.key)} />)}
          </Card>
        </section>
      )}
      {byCity.size === 0 && <Empty title="No sites match">Try the city name, or part of the site name.</Empty>}
      {view === 'map' && fix && byCity.size > 0 && (
        <section className="mb-7" data-nearest>
          <div className="caption">Nearest first</div>
          <Card className="divide-y overflow-hidden">
            {[...byCity.values()].flat().sort((a, b) => (kmTo(a.key) ?? 1e9) - (kmTo(b.key) ?? 1e9))
              .map((g) => <SiteRow key={g.key} g={g} showCity km={kmTo(g.key)} dates={datesBy.get(g.key)} visit={nextVisit(data.visits, g.key)} onPlan={() => setPlan(g.key)} />)}
          </Card>
        </section>
      )}
      <div className={cx('gap-6 xl:columns-2 [&>section]:mb-7 [&>section]:break-inside-avoid', view === 'map' && !!fix && 'hidden')}>
        {[...byCity.entries()].sort().map(([c, groups]) => (
          <section key={c}>
            <div className="caption">{c} · {groups.reduce((s, g) => s + g.assets, 0)} assets</div>
            <Card className="divide-y overflow-hidden">
              {groups.map((g) => <SiteRow key={g.key} g={g} km={kmTo(g.key)} dates={datesBy.get(g.key)} visit={nextVisit(data.visits, g.key)} onPlan={() => setPlan(g.key)} />)}
            </Card>
          </section>
        ))}
      </div>
      {closedShown.length > 0 && view === 'list' && (
        <section className="mb-7 mt-2" data-closed-sites>
          <button type="button" onClick={() => setShowClosed(!showClosed)} className="caption flex items-center gap-1.5 hover:text-slate-700">
            <Archive className="h-3.5 w-3.5" />Closed sites{city ? ` in ${city}` : ''} · {closedShown.length}<ChevronDown className={cx('h-3.5 w-3.5 transition', showClosed && 'rotate-180')} />
          </button>
          {showClosed && (
            <Card className="divide-y overflow-hidden">
              {closedShown.map((b) => (
                <Link key={b.id} to={`/sites/${b.id}`} className="row-press flex items-center justify-between px-4 py-3.5">
                  <span className="font-semibold text-slate-600">{b.name}<span className="ml-2 text-[14px] font-normal text-slate-400">{b.city}</span></span>
                  <span className="text-[13.5px] text-slate-400">Closed · open to reopen</span>
                </Link>
              ))}
            </Card>
          )}
        </section>
      )}
      {plan && (() => {
        const b = data.buildings.find((x) => x.id === plan);
        const g = report.groups.find((x) => x.key === plan);
        return b ? <ScheduleSheet open onClose={() => setPlan(null)} building={b} visit={nextVisit(data.visits, plan)} left={g ? g.assets - g.inDate : 0} /> : null;
      })()}
    </div>
  );
}

type Group = NonNullable<ReturnType<typeof buildReport>>['groups'][number];

/** One site: progress on the left; on the right, the planned visit or a Plan button. */
export function SiteRow({ g, showCity, visit, onPlan, km, dates }: { g: Group; showCity?: boolean; visit?: Visit; onPlan: () => void; km?: number | null; dates?: string[] }) {
  const left = g.assets - g.inDate;
  return (
    <div className="flex items-center" data-site={g.label}>
      <Link to={`/sites/${g.key}`} className="row-press flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold tracking-[-0.01em]">{g.label}{showCity && <span className="font-normal text-slate-500"> · {g.sub}</span>}
            {km != null && <span className="ml-2 align-[1px] text-[13px] font-medium text-slate-400 tabular" data-km>{fmtKm(km)}</span>}</div>
          <div className="mt-1 flex items-center gap-2 text-[14px] text-slate-500">
            <span className="w-14 shrink-0 sm:w-16"><Bar value={g.compliance} tone="brand" /></span>
            <span className={cx('truncate tabular', left === 0 && 'font-medium text-emerald-600')}>{left === 0 ? 'All done' : `${left} of ${g.assets} to inspect`}
              {dates?.length ? <span className="font-normal text-slate-500" data-dates> · Inspected {dates.map((d) => shortDay(d)).join(', ')}</span> : null}</span>
          </div>
        </div>
        {g.outOfService > 0 && <span className="shrink-0 rounded-full bg-rose-500/[.12] px-2.5 py-1 text-[12px] font-semibold text-rose-600">{g.outOfService}<span className="hidden sm:inline"> do not use</span></span>}
      </Link>
      <div className="shrink-0 pr-3">
        {visit ? (
          <button type="button" onClick={onPlan} data-visit-chip title={`Visit planned${visit.inspector ? ` · ${peopleLabel(visit.inspector)}` : ''}. Tap to change.`}
            className="flex h-9 items-center gap-1.5 rounded-full bg-brand-500/[.12] px-3 text-[14px] font-semibold text-brand-700 transition hover:bg-brand-500/[.18] active:scale-95">
            <CalendarCheck2 className="h-4 w-4" />{dayLabel(visit.date)}
            {visit.inspector && <span className="hidden font-medium text-brand-700/75 md:inline">· {peopleLabel(visit.inspector, true)}</span>}
          </button>
        ) : left > 0 ? (
          <button type="button" onClick={onPlan} data-plan
            className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[14px] font-semibold text-slate-500 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.1)] transition hover:bg-black/[.04] hover:text-brand-700 active:scale-95">
            <CalendarPlus className="h-4 w-4" />Plan
          </button>
        ) : null}
      </div>
    </div>
  );
}
