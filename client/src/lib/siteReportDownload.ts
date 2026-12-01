/** Builds and downloads a site's Equipment Inspection Report for the current quarter, from the data on this device. */
import { inspectionMonths, AIR_NOT_FILLED, markAirNotFilled, buildSiteReport, DEFAULT_TEMPLATES, quarterOf, todayISO, type Building, type EquipmentType } from '@think/shared';
import { db } from './db.ts';
import { productPhotoUrlByKey } from './products.ts';
import { siteReportPdf, type ReportImages } from './siteReportPdf.ts';

/** Who inspected, when it is not simply the names on the inspections (Sumit, 21 Nov 2026). */
const DONE_BY: Record<string, string[]> = { NKP: ['Ashish Dalal and team'], 'CapitaLand ITP': ['Ashish Dalal', 'Shikha Dixit'] };

const COMMENTS: Record<string, string> = { NKP: 'We need to fill air in all the Vissco wheelchairs.' };
const TYPES: EquipmentType[] = ['wheelchair', 'scoop_stretcher', 'folding_stretcher'];

/** Any image URL → a small JPEG data URL the PDF can embed (handles WebP too). Undefined when offline or broken. */
async function asJpeg(url: string, max = 420): Promise<string | undefined> {
  try {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    const bmp = await createImageBitmap(await res.blob());
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } catch { return undefined; }
}

/** Manrope as base64 TTFs for jsPDF (shared with the WCC). */
export async function reportFonts() {
  const ttf = async (w: number) => {
    const b = new Uint8Array(await (await fetch(`/fonts/Manrope-${w}.ttf`)).arrayBuffer());
    let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const [regular, bold, heavy] = await Promise.all([ttf(500), ttf(700), ttf(800)]);
  return { regular, bold, heavy };
}

export async function downloadSiteReport(building: Building): Promise<void> {
  const { doc, fileName } = await buildSiteReportPdf(building, quarterOf());
  doc.save(fileName);
}

/** The site's report for one quarter as a jsPDF document (the Billing page uploads it; the site page downloads it). */
export async function buildSiteReportPdf(building: Building, q: { from: string; to: string }) {
  const [client, floors, assets, inspections, templates] = await Promise.all([
    db.clients.get(building.clientId), db.floors.where('buildingId').equals(building.id).toArray(),
    db.assets.where('buildingId').equals(building.id).toArray(), db.inspections.where('buildingId').equals(building.id).toArray(),
    db.templates.toArray(),
  ]);
  const t = { ...DEFAULT_TEMPLATES, ...Object.fromEntries(templates.map((x) => [x.id, x])) };
  const built = buildSiteReport({ building, client, floors, assets, inspections, templates: t, from: q.from, to: q.to, doneBy: DONE_BY[building.name], today: todayISO() });
  const r = AIR_NOT_FILLED.includes(building.name) ? markAirNotFilled(built) : built;
  if (!r.inspected) throw new Error(`Nothing inspected at ${building.name} yet this quarter`);

  const img: ReportImages = { types: {}, products: {} };
  try { img.fonts = await reportFonts(); } catch { /* falls back to Helvetica */ }
  const keys = [...new Set([...r.failedRows.flatMap((u) => u.photoKeys), ...r.byType.flatMap((t) => t.photoKeys)])];
  await Promise.all([
    ...TYPES.map(async (type) => { const d = await asJpeg(`/equipment/photo-${type}.jpg`); if (d) img.types[type] = d; }),
    ...keys.map(async (k) => {
      const url = await productPhotoUrlByKey(k).catch(() => null);
      const d = url ? await asJpeg(url, 240) : undefined;
      if (d) img.products![k] = d;
    }),
  ]);
  return { doc: siteReportPdf(r, inspectionMonths(r.dates), img, COMMENTS[building.name]), report: r, fileName: `${building.city} - ${building.name} - Equipment Inspection Report.pdf` };
}
