/**
 * Equipment Inspection Report for one site: a branded, client-ready A4 PDF.
 *   Page 1: header with the fit-for-use score, site details, at-a-glance bar, one card per product (real photo),
 *           the action plan (what to replace / fit, with quantities) and the work done on site.
 *   Next:   one card per failed unit (photo, where it is, every failed part in plain words, the action), sign-off.
 * Pure jsPDF (no browser APIs), so the app and the bulk script draw the same report.
 */
import { GState, jsPDF } from 'jspdf';
import { EQUIPMENT_LABELS, type EquipmentType, type SiteReport, type SiteReportRow } from '@think/shared';

type RGB = [number, number, number];
const INK: RGB = [15, 23, 42], SLATE: RGB = [71, 85, 105], MUTED: RGB = [120, 130, 145], RULE: RGB = [226, 232, 240];
const TEAL: RGB = [13, 143, 122], TEAL_SOFT: RGB = [231, 246, 242], TEAL_LIGHT: RGB = [134, 214, 196];
const GREEN: RGB = [22, 163, 74], RED: RGB = [220, 38, 38], RED_SOFT: RGB = [254, 236, 236], AMBER: RGB = [217, 119, 6], AMBER_SOFT: RGB = [255, 245, 230];
const PANEL: RGB = [246, 248, 251], NOT: RGB = [203, 213, 225];
const W = 210, H = 297, MX = 14, CW = W - MX * 2, BOTTOM = H - 16;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const dates = (d: string[]) => (!d.length ? '—' : d.length <= 3 ? d.map(day).join(', ') : `${day(d[0])} – ${day(d[d.length - 1])}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TYPE_SHORT: Record<EquipmentType, [string, string]> = {
  wheelchair: ['wheelchair', 'wheelchairs'], scoop_stretcher: ['scoop stretcher', 'scoop stretchers'], folding_stretcher: ['foldable stretcher', 'foldable stretchers'],
} as Record<EquipmentType, [string, string]>;

/** Photos as JPEG data URLs: one per type, and optionally one per product key (see productKeys). */
export interface ReportImages { types: Partial<Record<EquipmentType, string>>; products?: Record<string, string> }

function text(doc: jsPDF, s: string | string[], x: number, y: number, o: { size?: number; bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center' } = {}) {
  doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size ?? 9); doc.setTextColor(...(o.color ?? INK));
  doc.text(s, x, y, o.align ? { align: o.align } : undefined);
}
const wrap = (doc: jsPDF, s: string, w: number, size: number, bold = false) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); return doc.splitTextToSize(s, w) as string[]; };

function photo(doc: jsPDF, data: string | undefined, x: number, y: number, w: number, h: number) {
  doc.setFillColor(255, 255, 255); doc.roundedRect(x, y, w, h, 2, 2, 'F');
  if (!data) return;
  try {
    const p = doc.getImageProperties(data);
    const s = Math.min((w - 2) / p.width, (h - 2) / p.height);
    const iw = p.width * s, ih = p.height * s;
    doc.addImage(data, p.fileType || 'JPEG', x + (w - iw) / 2, y + (h - ih) / 2, iw, ih, undefined, 'FAST');
  } catch { /* a bad image only leaves the white tile */ }
}

function sectionTitle(doc: jsPDF, y: number, title: string, note?: string) {
  doc.setFillColor(...TEAL); doc.roundedRect(MX, y - 3.6, 1.4, 4.6, 0.7, 0.7, 'F');
  text(doc, title, MX + 3.6, y, { size: 12, bold: true });
  if (note) text(doc, note, W - MX, y, { size: 8, color: MUTED, align: 'right' });
  return y + 6;
}

const HEAD_H = 48;
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB;
const alpha = (doc: jsPDF, o: number) => doc.setGState(new GState({ opacity: o, 'stroke-opacity': o }));
/** Tracked small caps, e.g. eyebrows and labels. */
const caps = (doc: jsPDF, s: string, x: number, y: number, size: number, color: RGB, align?: 'left' | 'right' | 'center') => {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(size); doc.setTextColor(...color);
  const cs = size * 0.045, w = doc.getTextWidth(s) + cs * (s.length - 1);
  doc.text(s, align === 'right' ? x - w : align === 'center' ? x - w / 2 : x, y, { charSpace: cs });
  return w;
};

/** The Think Health mark (the app icon): teal tile with a white tick. */
function mark(doc: jsPDF, x: number, y: number, s: number) {
  doc.setFillColor(19, 163, 139); doc.roundedRect(x, y, s, s * 0.8, s * 0.16, s * 0.16, 'F');
  doc.setDrawColor(255, 255, 255); doc.setLineWidth(s * 0.13); doc.setLineCap('round'); doc.setLineJoin('round');
  doc.lines([[s * 0.17, s * 0.17], [s * 0.35, -s * 0.38]], x + s * 0.25, y + s * 0.42, [1, 1], 'S');
}

function wordmark(doc: jsPDF, x: number, y: number, size: number) {
  text(doc, 'think', x, y, { size, bold: true, color: [255, 255, 255] });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(size);
  const tw = doc.getTextWidth('think');
  text(doc, 'health', x + tw + size * 0.04, y, { size, bold: true, color: [45, 212, 175] });
  return tw + size * 0.04 + doc.getTextWidth('health');
}

/** A ring gauge: faint track, coloured arc from 12 o'clock clockwise, round ends. */
function ring(doc: jsPDF, cx: number, cy: number, rad: number, pct: number, c: RGB) {
  doc.setLineCap('round'); doc.setLineWidth(2.4);
  alpha(doc, 0.12); doc.setDrawColor(255, 255, 255); doc.circle(cx, cy, rad, 'S'); alpha(doc, 1);
  if (pct <= 0) return;
  doc.setDrawColor(...c);
  const end = (Math.min(pct, 100) / 100) * Math.PI * 2, step = Math.PI / 90;
  const pt = (a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)];
  let [px, py] = pt(0);
  for (let a = step; a < end + step / 2; a += step) { const [qx, qy] = pt(Math.min(a, end)); doc.line(px, py, qx, qy); px = qx; py = qy; }
  if (pct < 3) { doc.setFillColor(...c); doc.circle(px, py, 1.2, 'F'); }
}

function header(doc: jsPDF, r: SiteReport, period: string, pct: number | null) {
  // Deep ink, gently lifting to the right.
  const A: RGB = [8, 15, 28], B: RGB = [17, 32, 48], n = 70;
  for (let i = 0; i < n; i++) { doc.setFillColor(...mix(A, B, i / (n - 1))); doc.rect((W / n) * i, 0, W / n + 0.2, HEAD_H, 'F'); }
  // Quiet concentric rings behind the score.
  const cx = W - MX - 21, cy = 24;
  doc.saveGraphicsState(); doc.rect(0, 0, W, HEAD_H, null); doc.clip(); doc.discardPath();
  doc.setLineWidth(0.25); doc.setDrawColor(45, 212, 175);
  [[24, 0.10], [33, 0.07], [43, 0.045], [54, 0.03]].forEach(([rad, o]) => { alpha(doc, o); doc.circle(cx, cy, rad, 'S'); });
  alpha(doc, 1); doc.restoreGraphicsState();
  // Teal-to-mint accent line along the bottom edge.
  for (let i = 0; i < n; i++) { doc.setFillColor(...mix([13, 143, 122], [94, 234, 212], i / (n - 1))); doc.rect((W / n) * i, HEAD_H, W / n + 0.2, 1.1, 'F'); }

  // Brand row.
  mark(doc, MX, 7.6, 6.4);
  const ww = wordmark(doc, MX + 8.6, 12.4, 13);
  alpha(doc, 0.25); doc.setDrawColor(255, 255, 255); doc.setLineWidth(0.25); doc.line(MX + 11.6 + ww, 8.6, MX + 11.6 + ww, 12.8); alpha(doc, 1);
  caps(doc, 'HEALTHCARE & SAFETY', MX + 14.4 + ww, 11.9, 6.2, [148, 163, 184]);

  // Title block.
  caps(doc, 'QUARTERLY SAFETY AUDIT', MX, 21.4, 6.4, [45, 212, 175]);
  text(doc, 'Equipment Inspection Report', MX, 30, { size: 22, bold: true, color: [255, 255, 255] });
  text(doc, r.site, MX, 37.4, { size: 12.5, bold: true, color: [241, 245, 249] });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); const sw = doc.getTextWidth(r.site);
  doc.setFillColor(45, 212, 175); doc.circle(MX + sw + 3, 36.3, 0.6, 'F');
  text(doc, r.city, MX + sw + 5.4, 37.4, { size: 12.5, color: [148, 163, 184] });
  // Chips: client, period.
  let x = MX;
  for (const chip of [r.client, period].filter(Boolean) as string[]) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7); const w = doc.getTextWidth(chip) + 6;
    alpha(doc, 0.09); doc.setFillColor(255, 255, 255); doc.roundedRect(x, 40.2, w, 5, 2.5, 2.5, 'F'); alpha(doc, 1);
    text(doc, chip, x + 3, 43.6, { size: 7, bold: true, color: [203, 213, 225] });
    x += w + 2;
  }

  // Score ring.
  if (pct != null) {
    const c: RGB = pct >= 90 ? [52, 211, 153] : pct >= 60 ? [251, 191, 36] : [248, 113, 113];
    ring(doc, cx, cy, 15, pct, c);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(21); const nw = doc.getTextWidth(String(pct));
    doc.setFontSize(10); const pw = doc.getTextWidth('%');
    text(doc, String(pct), cx - (nw + pw + 0.4) / 2, cy + 2.2, { size: 21, bold: true, color: [255, 255, 255] });
    text(doc, '%', cx - (nw + pw + 0.4) / 2 + nw + 0.4, cy + 2.2, { size: 10, bold: true, color: c });
    caps(doc, 'FIT FOR USE', cx, cy + 7, 5.2, [148, 163, 184], 'center');
    caps(doc, `${r.passed} OF ${r.inspected} PASSED`, cx, cy + 21.4, 5.6, c, 'center');
  }
}

/** Slim band on pages after the first. */
function miniHeader(doc: jsPDF, r: SiteReport) {
  doc.setFillColor(8, 15, 28); doc.rect(0, 0, W, 9, 'F');
  for (let i = 0; i < 70; i++) { doc.setFillColor(...mix([13, 143, 122], [94, 234, 212], i / 69)); doc.rect((W / 70) * i, 9, W / 70 + 0.2, 0.5, 'F'); }
  mark(doc, MX, 2.6, 4);
  wordmark(doc, MX + 5.6, 5.9, 8.4);
  caps(doc, `${r.site} · ${r.city}  —  EQUIPMENT INSPECTION REPORT`.toUpperCase(), W - MX, 5.7, 5.6, [148, 163, 184], 'right');
}

function infoCards(doc: jsPDF, r: SiteReport, y: number) {
  const loc = r.address ? (r.address.toLowerCase().startsWith(r.site.toLowerCase()) ? r.address : `${r.site}, ${r.address}`) : `${r.site}, ${r.city}`;
  const cards: [string, string][] = [['SITE LOCATION', loc], ['DATE OF INSPECTION', dates(r.dates)], ['INSPECTION DONE BY', r.doneBy.join(', ') || '—']];
  const gap = 4, cw = (CW - gap * 2) / 3;
  const lines = cards.map(([, v], i) => wrap(doc, v, (i === 0 ? cw : cw) - 8, 9.2).slice(0, 4));
  const h = 11 + Math.max(...lines.map((l) => l.length)) * 4.2;
  cards.forEach(([k], i) => {
    const x = MX + i * (cw + gap);
    doc.setFillColor(...PANEL); doc.roundedRect(x, y, cw, h, 2.4, 2.4, 'F');
    text(doc, k, x + 4, y + 6, { size: 6.8, bold: true, color: MUTED });
    text(doc, lines[i], x + 4, y + 11.4, { size: 9.2, bold: i > 0, color: INK });
  });
  return y + h + 4.5;
}

function glance(doc: jsPDF, r: SiteReport, y: number) {
  y = sectionTitle(doc, y, 'At a glance', `${r.inspected} of ${plural(r.total, 'unit')} inspected`);
  const parts: [number, RGB][] = [[r.passed, GREEN], [r.failed, RED], [r.notInspected, NOT]];
  const total = Math.max(1, r.total);
  let x = MX;
  doc.setFillColor(...RULE); doc.roundedRect(MX, y, CW, 6, 3, 3, 'F');
  parts.forEach(([n, c]) => { if (!n) return; const w = (n / total) * CW; doc.setFillColor(...c); doc.rect(x, y, w, 6, 'F'); x += w; });
  // round the bar's ends
  doc.setDrawColor(255, 255, 255); doc.setLineWidth(1.2); doc.roundedRect(MX - 0.6, y - 0.6, CW + 1.2, 7.2, 3.6, 3.6, 'S');
  y += 11;
  const legend: [string, number, RGB][] = [['Passed — fit for use', r.passed, GREEN], ['Failed — do not use', r.failed, RED], ['Not inspected yet', r.notInspected, NOT]];
  legend.forEach(([label, n, c], i) => {
    const lx = MX + i * (CW / 3);
    doc.setFillColor(...c); doc.circle(lx + 1.6, y - 1.3, 1.6, 'F');
    text(doc, String(n), lx + 5, y, { size: 13, bold: true, color: n && c !== NOT ? c : INK });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); const nw = doc.getTextWidth(String(n));
    text(doc, label, lx + 6.5 + nw, y, { size: 8.4, color: SLATE });
  });
  return y + 8;
}

function typeCards(doc: jsPDF, r: SiteReport, y: number, img: ReportImages) {
  const types = r.byType.filter((t) => t.total);
  y = sectionTitle(doc, y, 'Equipment inspected');
  const gap = 4, cw = (CW - gap * 2) / 3, h = 56;
  types.forEach((t, i) => {
    const x = MX + i * (cw + gap);
    doc.setDrawColor(...RULE); doc.setLineWidth(0.3); doc.setFillColor(255, 255, 255); doc.roundedRect(x, y, cw, h, 2.6, 2.6, 'FD');
    photo(doc, t.photoKeys.map((k) => img.products?.[k]).find(Boolean) ?? img.types[t.type], x + 3, y + 3, cw - 6, 26);
    text(doc, EQUIPMENT_LABELS[t.type], x + 4, y + 35, { size: 10.5, bold: true });
    { const count = `${t.inspected} of ${t.total} inspected`; let words = t.product.split(/\s+/).filter(Boolean); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
      const line = () => [words.join(' '), count].filter(Boolean).join('  ·  ');
      while (words.length && doc.getTextWidth(line()) > cw - 8) words = words.slice(0, -1);
      text(doc, line(), x + 4, y + 40.5, { size: 8, color: MUTED }); }
    // pills
    const pill = (label: string, c: RGB, soft: RGB, px: number) => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); const w = doc.getTextWidth(label) + 5;
      doc.setFillColor(...soft); doc.roundedRect(px, y + 44, w, 6, 3, 3, 'F'); text(doc, label, px + 2.5, y + 48.2, { size: 8, bold: true, color: c });
      return px + w + 2;
    };
    let px = pill(`${t.passed} passed`, GREEN, [232, 248, 238], x + 4);
    if (t.failed) px = pill(`${t.failed} failed`, RED, RED_SOFT, px);
  });
  return y + h + 6;
}

const IMPORTANCE = ['new_unit', 'tyre', 'brakes', 'belts', 'rests', 'locks', 'anti_tipper', 'bearing', 'repair', 'air', 'grease'];

function actionPlan(doc: jsPDF, r: SiteReport, y: number) {
  const plan = [...r.actionPlan].sort((a, b) => IMPORTANCE.indexOf(a.need) - IMPORTANCE.indexOf(b.need));
  if (y + 18 + plan.length * 10.5 > BOTTOM) { doc.addPage(); y = 18; }
  y = sectionTitle(doc, y, 'Action plan', r.failed ? `for the ${plural(r.failed, 'failed unit')} · re-inspect each after repair` : undefined);
  if (!plan.length) {
    doc.setFillColor(232, 248, 238); doc.roundedRect(MX, y, CW, 11, 2.4, 2.4, 'F');
    text(doc, 'Every inspected unit is fit for use. No action needed.', MX + 5, y + 7, { size: 9.5, bold: true, color: GREEN });
    y += 15;
  } else {
    const rowH = 10.5;
    doc.setFillColor(...PANEL); doc.roundedRect(MX, y, CW, plan.length * rowH + 3, 2.4, 2.4, 'F');
    plan.forEach((a, i) => {
      const ry = y + 1.5 + i * rowH;
      const urgent = a.need === 'new_unit';
      const c = urgent ? RED : AMBER, soft = urgent ? RED_SOFT : AMBER_SOFT;
      const qty = a.need === 'belts' ? a.belts : a.units;
      doc.setFillColor(...soft); doc.roundedRect(MX + 3, ry + 1.6, 12, 7, 2, 2, 'F');
      text(doc, String(qty), MX + 9, ry + 6.6, { size: 10.5, bold: true, color: c, align: 'center' });
      const what = a.label;
      text(doc, what, MX + 19, ry + 5.2, { size: 9.6, bold: true, color: urgent ? RED : INK });
      const on = Object.entries(a.byType).map(([type, n]) => plural(n!, TYPE_SHORT[type as EquipmentType][0], TYPE_SHORT[type as EquipmentType][1])).join(', ') + (a.need === 'belts' ? ` · ${plural(a.belts, 'belt')} in all` : '');
      text(doc, on, MX + 19, ry + 9, { size: 7.8, color: MUTED });
      if (i < plan.length - 1) { doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(MX + 19, ry + rowH + 0.2, MX + CW - 4, ry + rowH + 0.2); }
    });
    y += plan.length * rowH + 7;
  }
  if (r.airFilled) {
    if (y + 12 > BOTTOM) { doc.addPage(); y = 18; }
    doc.setFillColor(...TEAL_SOFT); doc.roundedRect(MX, y, CW, 10, 2.4, 2.4, 'F');
    doc.setFillColor(...TEAL); doc.circle(MX + 5, y + 5, 1.8, 'F');
    text(doc, 'Work done on site:', MX + 9, y + 6.3, { size: 8.8, bold: true, color: TEAL });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.8); const lw = doc.getTextWidth('Work done on site:');
    text(doc, `tyre air filled to optimum range on ${r.airFilled === 1 ? 'the Vissco wheelchair' : `all ${r.airFilled} Vissco wheelchairs`}.`, MX + 10.5 + lw, y + 6.3, { size: 8.8, color: INK });
    y += 14;
  }
  return y;
}

function cross(doc: jsPDF, x: number, y: number) {
  doc.setFillColor(...RED); doc.circle(x, y, 1.5, 'F');
  doc.setDrawColor(255, 255, 255); doc.setLineWidth(0.45);
  doc.line(x - 0.6, y - 0.6, x + 0.6, y + 0.6); doc.line(x - 0.6, y + 0.6, x + 0.6, y - 0.6);
}

const COLS = { thumb: 13, unit: 44, what: 70, action: CW - 13 - 44 - 70 };

function failedHead(doc: jsPDF, y: number) {
  doc.setFillColor(...INK); doc.roundedRect(MX, y, CW, 7, 1.6, 1.6, 'F');
  let x = MX + COLS.thumb;
  for (const [t, w] of [['Unit and location', COLS.unit], ['What failed', COLS.what], ['Action', COLS.action]] as [string, number][]) {
    text(doc, t, x + 2, y + 4.7, { size: 7.6, bold: true, color: [255, 255, 255] }); x += w;
  }
  return y + 7;
}

function unitRow(doc: jsPDF, u: SiteReportRow, y: number, img: ReportImages, zebra: boolean): number | null {
  const urgent = u.needs.includes('new_unit');
  const sub = wrap(doc, [u.location, [EQUIPMENT_LABELS[u.type], u.product].filter(Boolean).join(' · ')].join('\n'), COLS.unit - 4, 7.2);
  const remarks = [...new Set(u.checks.map((c) => c.remark).filter(Boolean))].join('; ') || 'Not fit for use';
  const what = wrap(doc, remarks, COLS.what - 4, 8);
  const parts = wrap(doc, `Failed: ${[...new Set(u.checks.map((c) => c.part))].join(', ')}`, COLS.what - 4, 6.9);
  const actionText = urgent ? 'Needs new unit — replace' : u.action.replace(/^Air filled to optimum range\.\s*/, '').replace(/\.?\s*Re-inspect after repair\.?$/, '');
  const action = wrap(doc, actionText, COLS.action - 4, 8, true);
  const h = Math.max(14, 4 + Math.max(4 + sub.length * 3.2, what.length * 3.6 + parts.length * 3 + 1.5, action.length * 3.6 + (u.airFilled && !urgent ? 4.6 : 0)) + 2);
  if (y + h > BOTTOM) return null;
  if (zebra) { doc.setFillColor(...PANEL); doc.rect(MX, y, CW, h, 'F'); }
  doc.setFillColor(...(urgent ? RED : AMBER)); doc.rect(MX, y, 0.9, h, 'F');
  const pic = u.photoKeys.map((k) => img.products?.[k]).find(Boolean) ?? img.types[u.type];
  photo(doc, pic, MX + 2, y + 2, 10, 10);
  let x = MX + COLS.thumb;
  text(doc, u.tag, x + 2, y + 5, { size: 8.6, bold: true });
  text(doc, sub, x + 2, y + 8.6, { size: 7.2, color: u.location.startsWith('Location') ? MUTED : SLATE });
  x += COLS.unit;
  text(doc, what, x + 2, y + 5, { size: 8, color: INK });
  text(doc, parts, x + 2, y + 5.4 + what.length * 3.6, { size: 6.9, color: MUTED });
  x += COLS.what;
  text(doc, action, x + 2, y + 5, { size: 8, bold: true, color: urgent ? RED : INK });
  if (u.airFilled && !urgent) {
    const ty = y + 5.6 + action.length * 3.6;
    doc.setFillColor(...TEAL_SOFT); doc.roundedRect(x + 2, ty - 2.6, 23, 3.8, 1.4, 1.4, 'F');
    text(doc, 'Air filled on site', x + 3.2, ty, { size: 6.4, bold: true, color: TEAL });
  }
  doc.setDrawColor(...RULE); doc.setLineWidth(0.2); doc.line(MX, y + h, MX + CW, y + h);
  return y + h;
}

export const TRAINING_ITEMS = ['Wheelchair', 'Scoop Stretcher', 'Foldable Stretcher', 'AED Machine'];
export const TRAINING_ACTION = 'Training on how to use these items is important. All site people who assisted with the inspection were not aware of the full features and usage of the Wheelchair, Scoop Stretcher, Foldable Stretcher and AED Machine.';

/** The closing action: a dark, branded panel that matches the cover header. */
function trainingAction(doc: jsPDF, y: number) {
  const tx = MX + 24, tw = CW - 30;
  const body = wrap(doc, 'All site people who assisted with the inspection were not aware of the full features and usage of:', tw, 9.4);
  const h = 31 + body.length * 4.4 + 10;
  if (y + h + 6 + 34 > BOTTOM) { doc.addPage(); y = 18; } // keep it with the sign-off
  y += 6;
  // Panel: deep ink gradient, rounded, with a mint edge glow.
  doc.saveGraphicsState(); doc.roundedRect(MX, y, CW, h, 3.2, 3.2, null); doc.clip(); doc.discardPath();
  const n = 60, A: RGB = [8, 15, 28], B: RGB = [17, 32, 48];
  for (let i = 0; i < n; i++) { doc.setFillColor(...mix(A, B, i / (n - 1))); doc.rect(MX + (CW / n) * i, y, CW / n + 0.2, h, 'F'); }
  doc.setLineWidth(0.25); doc.setDrawColor(45, 212, 175);
  [[18, 0.10], [28, 0.06], [40, 0.035]].forEach(([rad, o]) => { alpha(doc, o); doc.circle(MX + CW - 6, y + h / 2, rad, 'S'); });
  alpha(doc, 1);
  for (let i = 0; i < n; i++) { doc.setFillColor(...mix([13, 143, 122], [94, 234, 212], i / (n - 1))); doc.rect(MX + (CW / n) * i, y + h - 1, CW / n + 0.2, 1, 'F'); }
  doc.restoreGraphicsState();
  // Badge: amber ring with an exclamation mark.
  const bx = MX + 12, by = y + 15;
  doc.setFillColor(251, 191, 36); alpha(doc, 0.16); doc.circle(bx, by, 7.4, 'F'); alpha(doc, 1);
  doc.setDrawColor(251, 191, 36); doc.setLineWidth(0.7); doc.circle(bx, by, 5.4, 'S');
  text(doc, '!', bx, by + 2.5, { size: 14, bold: true, color: [251, 191, 36], align: 'center' });
  // Words.
  caps(doc, 'ACTION REQUIRED  ·  TRAINING', tx, y + 9, 6.6, [251, 191, 36]);
  text(doc, 'Training on how to use these items is important', tx, y + 16.5, { size: 13, bold: true, color: [255, 255, 255] });
  text(doc, body, tx, y + 23, { size: 9.4, color: [203, 213, 225] });
  // Equipment chips.
  let cx = tx; const cy = y + 25.5 + body.length * 4.4;
  for (const item of TRAINING_ITEMS) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.4); const w = doc.getTextWidth(item) + 9;
    alpha(doc, 0.1); doc.setFillColor(255, 255, 255); doc.roundedRect(cx, cy, w, 6.4, 3.2, 3.2, 'F'); alpha(doc, 1);
    doc.setFillColor(45, 212, 175); doc.circle(cx + 3.2, cy + 3.2, 0.9, 'F');
    text(doc, item, cx + 5.4, cy + 4.4, { size: 8.4, bold: true, color: [255, 255, 255] });
    cx += w + 2.4;
  }
  return y + h + 2;
}

function signOff(doc: jsPDF, r: SiteReport, y: number) {
  if (y + 30 > BOTTOM) { doc.addPage(); y = 20; }
  y += 6;
  const cw = (CW - 10) / 2;
  [['Inspected by', r.doneBy.join(', ') || '—'], ['Verified by', 'Think Healthcare and Safety']].forEach(([k, v], i) => {
    const x = MX + i * (cw + 10);
    doc.setDrawColor(...SLATE); doc.setLineWidth(0.3); doc.line(x, y + 12, x + cw, y + 12);
    text(doc, k.toUpperCase(), x, y + 17, { size: 6.8, bold: true, color: MUTED });
    text(doc, v, x, y + 21.5, { size: 8.8, bold: true, color: INK });
    text(doc, 'Signature and date', x + cw, y + 17, { size: 6.8, color: MUTED, align: 'right' });
  });
  return y + 26;
}

export function siteReportPdf(r: SiteReport, period: string, img: ReportImages = { types: {} }, comment?: string): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  doc.setProperties({ title: `Equipment Inspection Report — ${r.site}, ${r.city}`, author: 'Think Healthcare and Safety', creator: 'Think Inspect' });
  const pct = r.inspected ? Math.round((r.passed / r.inspected) * 100) : null;
  header(doc, r, period, pct);
  let y = infoCards(doc, r, HEAD_H + 7);
  y = glance(doc, r, y + 3);
  y = typeCards(doc, r, y + 2, img);
  y = actionPlan(doc, r, y);
  if (comment) {
    const lines = wrap(doc, comment, CW - 34, 8.8);
    const h = 6 + lines.length * 4;
    if (y + h + 2 > BOTTOM) { doc.addPage(); y = 18; }
    doc.setFillColor(...AMBER_SOFT); doc.roundedRect(MX, y, CW, h, 2.4, 2.4, 'F');
    doc.setFillColor(...AMBER); doc.circle(MX + 5, y + 5, 1.8, 'F');
    text(doc, 'Comment:', MX + 9, y + 6.3, { size: 8.8, bold: true, color: AMBER });
    text(doc, lines, MX + 27, y + 6.3, { size: 8.8, color: INK });
    y += h + 4;
  }

  if (r.failedRows.length) {
    if (y + 40 > BOTTOM) { doc.addPage(); y = 18; } else y += 2;
    y = sectionTitle(doc, y, 'Failed equipment', `${plural(r.failedRows.length, 'unit')} · do not use until repaired and re-inspected`);
    y = failedHead(doc, y);
    r.failedRows.forEach((u, i) => {
      let next = unitRow(doc, u, y, img, i % 2 === 1);
      if (next == null) { doc.addPage(); y = failedHead(doc, 16); next = unitRow(doc, u, y, img, i % 2 === 1) ?? y + 14; }
      y = next;
    });
  }
  y = trainingAction(doc, y);
  signOff(doc, r, y);

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    if (i > 1) miniHeader(doc, r);
    doc.setDrawColor(...RULE); doc.setLineWidth(0.3); doc.line(MX, H - 11.5, W - MX, H - 11.5);
    text(doc, 'Think Healthcare and Safety  ·  Equipment Inspection Report', MX, H - 7.5, { size: 7, color: MUTED });
    text(doc, `Report date ${day(r.generatedOn)}  ·  Page ${i} of ${pages}`, W - MX, H - 7.5, { size: 7, color: MUTED, align: 'right' });
  }
  return doc;
}
