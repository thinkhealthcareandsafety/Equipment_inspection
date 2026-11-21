/** Builds and downloads a site's Equipment Inspection Report for the current quarter, from the data on this device. */
import { buildSiteReport, DEFAULT_TEMPLATES, quarterLabel, quarterOf, todayISO, type Building } from '@think/shared';
import { db } from './db.ts';
import { siteReportPdf } from './siteReportPdf.ts';

/** Who inspected, when it is not simply the names on the inspections (Sumit, 21 Nov 2026). */
const DONE_BY: Record<string, string[]> = { NKP: ['Ashish Dalal and team'], 'CapitaLand ITP': ['Ashish Dalal', 'Shikha Dixit'] };

export async function downloadSiteReport(building: Building): Promise<void> {
  const q = quarterOf();
  const [client, floors, assets, inspections, templates] = await Promise.all([
    db.clients.get(building.clientId), db.floors.where('buildingId').equals(building.id).toArray(),
    db.assets.where('buildingId').equals(building.id).toArray(), db.inspections.where('buildingId').equals(building.id).toArray(),
    db.templates.toArray(),
  ]);
  const t = { ...DEFAULT_TEMPLATES, ...Object.fromEntries(templates.map((x) => [x.id, x])) };
  const r = buildSiteReport({ building, client, floors, assets, inspections, templates: t, from: q.from, to: q.to, doneBy: DONE_BY[building.name], today: todayISO() });
  if (!r.inspected) throw new Error(`Nothing inspected at ${building.name} yet this quarter`);
  siteReportPdf(r, quarterLabel(q)).save(`${building.city} - ${building.name} - Equipment Inspection Report.pdf`);
}
