/**
 * The Equipment Inspection Report for one site, as a branded A4 PDF (1–2 pages).
 * Pure jsPDF (no browser APIs), so the same code runs in the app and in a bulk script.
 */
import { jsPDF } from 'jspdf';
import { NEED_LABELS, type Need, type SiteReport } from '@think/shared';

type RGB = [number, number, number];
const INK: RGB = [17, 24, 39], MUTED: RGB = [100, 108, 120], TEAL: RGB = [13, 143, 122], TEAL_LIGHT: RGB = [150, 220, 205];
const GREEN: RGB = [5, 122, 85], RED: RGB = [190, 18, 60], AMBER: RGB = [180, 83, 9], RULE: RGB = [226, 230, 236];
const W = 210, H = 297, MX = 14, CW = W - MX * 2;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const datesLabel = (d: string[]) => (!d.length ? '—' : d.length <= 3 ? d.map(day).join(', ') : `${day(d[0])} to ${day(d[d.length - 1])} (${d.length} days)`);

function logo(doc: jsPDF, right: number, top: number) {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
  const hw = doc.getTextWidth('health') + 3.4;
  doc.setFillColor(...TEAL); doc.roundedRect(right - hw, top, hw, 5.2, 1.3, 1.3, 'F');
  doc.setTextColor(255, 255, 255); doc.text('health', right - hw + 1.7, top + 3.8);
  doc.setFontSize(15); doc.text('think', right - hw - 1.2, top + 9.4, { align: 'right' });
}

function heading(doc: jsPDF, y: number, text: string) {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.setTextColor(...INK); doc.text(text, MX, y);
  doc.setDrawColor(...TEAL); doc.setLineWidth(0.6); doc.line(MX, y + 1.8, MX + 14, y + 1.8);
  return y + 7;
}

type Col = { title: string; w: number; align?: 'left' | 'right' | 'center' };
function table(doc: jsPDF, y: number, cols: Col[], rows: string[][], color?: (r: number, c: number) => RGB | null) {
  const head = () => {
    doc.setFillColor(...INK); doc.rect(MX, y, CW, 6.4, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.6); doc.setTextColor(255, 255, 255);
    let x = MX;
    for (const c of cols) { doc.text(c.title, c.align === 'right' ? x + c.w - 1.6 : c.align === 'center' ? x + c.w / 2 : x + 1.6, y + 4.3, { align: c.align ?? 'left' }); x += c.w; }
    y += 6.4;
  };
  head();
  rows.forEach((r, ri) => {
    doc.setFontSize(7.6); doc.setFont('helvetica', 'normal');
    const wrapped = r.map((cell, i) => doc.splitTextToSize(cell ?? '', cols[i].w - 3.2) as string[]);
    const h = Math.max(6, Math.max(...wrapped.map((w) => w.length)) * 3.35 + 2.6);
    if (y + h > H - 18) { doc.addPage(); y = 16; head(); doc.setFontSize(7.6); }
    if (ri % 2 === 1) { doc.setFillColor(247, 248, 250); doc.rect(MX, y, CW, h, 'F'); }
    doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(MX, y + h, MX + CW, y + h);
    let x = MX;
    wrapped.forEach((lines, i) => {
      const c = color?.(ri, i) ?? null;
      doc.setTextColor(...(c ?? INK)); doc.setFont('helvetica', c ? 'bold' : 'normal');
      doc.text(lines, cols[i].align === 'right' ? x + cols[i].w - 1.6 : cols[i].align === 'center' ? x + cols[i].w / 2 : x + 1.6, y + 4.2, { align: cols[i].align ?? 'left' });
      x += cols[i].w;
    });
    y += h;
  });
  return y;
}

const NEED_ORDER: Need[] = ['new_unit', 'tyre', 'belts', 'brakes', 'rests', 'locks', 'anti_tipper', 'bearing', 'air', 'grease', 'repair'];

export function siteReportPdf(r: SiteReport, period: string): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  doc.setProperties({ title: `Equipment Inspection Report — ${r.site}`, author: 'Think Healthcare and Safety', creator: 'Think Inspect' });

  // Header band
  doc.setFillColor(...INK); doc.rect(0, 0, W, 36, 'F');
  doc.setFillColor(...TEAL); doc.rect(0, 36, W, 1.4, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(...TEAL_LIGHT); doc.text('THINK HEALTHCARE AND SAFETY', MX, 12);
  doc.setFontSize(19); doc.setTextColor(255, 255, 255); doc.text('Equipment Inspection Report', MX, 22);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(205, 210, 220); doc.text(`${r.site} · ${r.city} · ${period}`, MX, 29.5);
  logo(doc, W - MX, 12);

  // Details
  let y = 46;
  const kv: [string, string][] = [
    ['Site location', [r.site, r.address].filter(Boolean).join(', ')], ['City', r.city],
    ['Date of inspection', datesLabel(r.dates)], ['Inspection done by', r.doneBy.join(', ') || '—'],
    ['Client', r.client || '—'], ['Report date', day(r.generatedOn)],
  ];
  const colW = CW / 2;
  for (let i = 0; i < kv.length; i += 2) {
    let rowH = 0;
    for (let j = 0; j < 2; j++) {
      const [k, v] = kv[i + j]; const x = MX + j * colW;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(...MUTED); doc.text(k.toUpperCase(), x, y);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...INK);
      const lines = doc.splitTextToSize(v, colW - 6) as string[];
      doc.text(lines.slice(0, 3), x, y + 4.6); rowH = Math.max(rowH, 4.6 + Math.min(3, lines.length) * 4);
    }
    y += rowH + 4;
  }

  // Tiles
  y += 1;
  const tiles: [string, string, RGB][] = [
    ['Equipment inspected', `${r.inspected}${r.total !== r.inspected ? ` of ${r.total}` : ''}`, INK],
    ['Passed (fit for use)', String(r.passed), r.passed ? GREEN : MUTED],
    ['Failed (do not use)', String(r.failed), r.failed ? RED : MUTED],
    ['Not inspected yet', String(r.notInspected), r.notInspected ? AMBER : MUTED],
  ];
  const tw = CW / 4;
  tiles.forEach(([label, value, c], i) => {
    const x = MX + i * tw;
    doc.setDrawColor(...RULE); doc.setLineWidth(0.3); doc.roundedRect(x + 0.8, y, tw - 1.6, 19, 2, 2);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...c); doc.text(value, x + 4.5, y + 10);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.4); doc.setTextColor(...MUTED); doc.text(label, x + 4.5, y + 15.5);
  });
  y += 27;

  // By type
  y = heading(doc, y, 'Equipment by type');
  y = table(doc, y, [
    { title: 'Equipment', w: 62 }, { title: 'At site', w: 28, align: 'center' }, { title: 'Inspected', w: 30, align: 'center' },
    { title: 'Passed', w: 30, align: 'center' }, { title: 'Failed', w: 32, align: 'center' },
  ], r.byType.map((t) => [t.label, String(t.total), String(t.inspected), String(t.passed), String(t.failed)]),
  (_r, c) => (c === 3 ? GREEN : c === 4 ? RED : null));
  y += 8;

  // Summary
  y = heading(doc, y, 'Summary');
  doc.setFontSize(9.2);
  for (const t of r.byType.filter((x) => x.inspected)) {
    const parts = [`${t.passed} passed`, ...NEED_ORDER.filter((n) => t.needs[n]).map((n) =>
      n === 'belts' ? `${t.needs[n]} ${NEED_LABELS[n].toLowerCase()} (${t.belts} belt${t.belts === 1 ? '' : 's'})` : `${t.needs[n]} ${NEED_LABELS[n].toLowerCase()}`)];
    const text = `${t.label} (${t.inspected} inspected): ${parts.join(' · ')}`;
    const lines = doc.splitTextToSize(text, CW - 6) as string[];
    if (y + lines.length * 4.4 > H - 20) { doc.addPage(); y = 18; }
    doc.setFillColor(...TEAL); doc.circle(MX + 1.2, y - 1.2, 0.9, 'F');
    doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK); doc.text(lines, MX + 4.5, y);
    y += lines.length * 4.4 + 1.6;
  }
  if (r.airFilled) {
    const note = `Work done on site: tyre air filled to optimum range on ${r.airFilled === 1 ? 'the Vissco wheelchair' : `all ${r.airFilled} Vissco wheelchairs`}.`;
    doc.setFillColor(236, 249, 245); doc.roundedRect(MX, y, CW, 8, 1.6, 1.6, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.6); doc.setTextColor(...TEAL); doc.text(note, MX + 3, y + 5.3);
    y += 12;
  }
  if (!r.failed) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(...GREEN); doc.text('Every inspected unit passed and is fit for use.', MX, y + 2); y += 8;
  }

  // Failed equipment
  if (r.failedRows.length) {
    y += 3;
    if (y > H - 60) { doc.addPage(); y = 18; }
    y = heading(doc, y, `Failed equipment (${r.failedRows.length})`);
    const TYPE: Record<string, string> = { wheelchair: 'Wheelchair', scoop_stretcher: 'Scoop', folding_stretcher: 'Folding' };
    y = table(doc, y, [
      { title: '#', w: 7, align: 'center' }, { title: 'Unit', w: 27 }, { title: 'Building', w: 16 }, { title: 'Floor', w: 18 },
      { title: 'Type', w: 17 }, { title: 'Reason for failure', w: 52 }, { title: 'Action', w: 45 },
    ], r.failedRows.map((x, i) => [String(i + 1), x.tag, x.building, x.floor, TYPE[x.type] ?? x.type, x.reason, x.action]),
    (_r, c) => (c === 6 && r.failedRows[_r].needs.includes('new_unit') ? RED : null));
    y += 6;
  }

  // Sign-off
  if (y > H - 34) { doc.addPage(); y = 20; }
  doc.setDrawColor(...RULE); doc.setLineWidth(0.3); doc.line(MX, y + 12, MX + 62, y + 12); doc.line(W - MX - 62, y + 12, W - MX, y + 12);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.6); doc.setTextColor(...MUTED);
  doc.text(`Inspected by: ${r.doneBy.join(', ') || '—'}`, MX, y + 16);
  doc.text('Verified by (Think Healthcare and Safety)', W - MX, y + 16, { align: 'right' });

  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(...MUTED);
    doc.text(`Think Healthcare and Safety · Equipment Inspection Report · ${r.site}, ${r.city}`, MX, H - 9);
    doc.text(`Page ${i} of ${n}`, W - MX, H - 9, { align: 'right' });
  }
  return doc;
}
