/**
 * Work Completion Certificate (approved design, 23–24 Nov 2026): letterhead, certificate number and date, title, site,
 * "To whomsoever it may concern," one paragraph, the work details, the company stamp with the authorised signature.
 * Pure jsPDF; fonts and images are passed in as base64 / data URLs.
 */
import { GState, jsPDF } from 'jspdf';

export interface WccData {
  no: string; issued: string; site: string; city: string; address: string; client: string;
  month: string; total: number; equipment: string; po: string; invoice: string; by: string; date: string;
}
export interface WccAssets { logo?: string; stamp?: string; fonts?: { regular: string; bold: string; heavy: string }; title?: string }

type RGB = [number, number, number];
const NAVY: RGB = [2, 75, 110], INK: RGB = [19, 32, 46], SOFT: RGB = [75, 88, 103], FAINT: RGB = [138, 150, 164], RULE: RGB = [215, 222, 230], GOLD: RGB = [176, 141, 60];
const W = 210, H = 297, MX = 22, CW = W - MX * 2;
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const inWords = (n: number) => (n <= 20 ? WORDS[n] : n < 100 ? `${TENS[Math.floor(n / 10)]}${n % 10 ? '-' + WORDS[n % 10] : ''}` : String(n));

export function wccPdf(d: WccData, a: WccAssets = {}): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  doc.setProperties({ title: `Work Completion Certificate — ${d.site}, ${d.city}`, author: 'Think Health Care and Safety' });
  let F = 'helvetica', T = 'times';
  if (a.fonts) {
    for (const [style, b64] of [['normal', a.fonts.regular], ['bold', a.fonts.bold], ['heavy', a.fonts.heavy]] as const) {
      doc.addFileToVFS(`Manrope-${style}.ttf`, b64); doc.addFont(`Manrope-${style}.ttf`, 'Manrope', style);
    }
    F = 'Manrope';
  }
  if (a.title) { doc.addFileToVFS('Cormorant-700.ttf', a.title); doc.addFont('Cormorant-700.ttf', 'Cormorant', 'bold'); T = 'Cormorant'; }
  const font = (style: 'normal' | 'bold' | 'heavy', size: number, color: RGB = INK) => {
    doc.setFont(F, F === 'helvetica' && style === 'heavy' ? 'bold' : style); doc.setFontSize(size); doc.setTextColor(...color);
  };
  const text = (s: string | string[], x: number, y: number, align?: 'left' | 'right' | 'center') => doc.text(s, x, y, align ? { align } : undefined);

  // Frame: one thin navy line.
  doc.setDrawColor(...NAVY); doc.setLineWidth(0.5); doc.rect(9, 9, W - 18, H - 18);

  // Letterhead.
  let y = 18;
  if (a.logo) { try { const p = doc.getImageProperties(a.logo); const h = 13; doc.addImage(a.logo, 'PNG', MX, y, (p.width / p.height) * h, h); } catch { /* no logo */ } }
  font('heavy', 10.2, NAVY); text('Think Health Care and Safety', W - MX, y + 3, 'right');
  font('normal', 7.8, SOFT);
  ['3rd Floor, Rainbow Plaza, Rahatani', 'Pimpri Chinchwad, Pune 411017', '+91 98231 01908 · quotations@thinkhealth.in', 'www.thinkhealth.in']
    .forEach((l, i) => text(l, W - MX, y + 7.4 + i * 3.6, 'right'));
  y = 41;
  doc.setDrawColor(...RULE); doc.setLineWidth(0.25); doc.line(MX, y, W - MX, y); doc.line(MX, y + 8, W - MX, y + 8);
  font('normal', 8.4, SOFT); text('Certificate No. ', MX, y + 5.3);
  doc.setFont(F, 'bold'); doc.setTextColor(...INK); text(d.no, MX + doc.getTextWidth('Certificate No. ') + 0.4, y + 5.3);
  font('bold', 8.4, INK); const dw = doc.getTextWidth(d.issued); text(d.issued, W - MX, y + 5.3, 'right');
  font('normal', 8.4, SOFT); text('Date of issue: ', W - MX - dw - 0.6, y + 5.3, 'right');

  // Title, ornament, site.
  y = 66;
  doc.setFont(T, 'bold'); doc.setFontSize(27); doc.setTextColor(...NAVY); text('Work Completion Certificate', W / 2, y, 'center');
  doc.setDrawColor(...GOLD); doc.setLineWidth(0.3); doc.line(W / 2 - 30, y + 6, W / 2 - 4, y + 6); doc.line(W / 2 + 4, y + 6, W / 2 + 30, y + 6);
  doc.setFillColor(...GOLD); doc.circle(W / 2, y + 6, 0.8, 'F');
  doc.setFont(T, 'bold'); doc.setFontSize(19); doc.setTextColor(...INK);
  const siteW = doc.getTextWidth(d.site); const cityTxt = ` · ${d.city}`; const cityW = doc.getTextWidth(cityTxt);
  text(d.site, W / 2 - (siteW + cityW) / 2, y + 16);
  doc.setTextColor(...FAINT); text(cityTxt, W / 2 - (siteW + cityW) / 2 + siteW, y + 16);

  // Salutation and paragraph (bold runs inline).
  y = 98;
  font('bold', 10.6, INK); text('To whomsoever it may concern,', MX, y);
  doc.setDrawColor(...INK); doc.setLineWidth(0.25); doc.line(MX, y + 1.2, MX + doc.getTextWidth('To whomsoever it may concern,'), y + 1.2);
  const runs: [string, boolean][] = [
    ['This is to certify that ', false], ['Think Health Care and Safety', true], [` has successfully completed the ${d.month} inspection of `, false],
    [`${inWords(d.total)} (${d.total}) emergency equipment units (${d.equipment})`, true], [` at ${d.site}, ${d.city}, for `, false], [d.client, true], ['.', false],
  ];
  y = richParagraph(doc, F, runs, MX, y + 10, CW, 10.6, 5.6);
  font('normal', 10.2, INK); text('Thank you for the opportunity, and assuring you of our best services always.', MX, y + 4);

  // Work details.
  y += 13;
  const rows: [string, string][] = [
    ['Site', `${d.site}, ${d.address}`],
    ['Name of work / project', `Emergency Equipment Inspection & Readiness Assessment – JPMC/JLL (${d.month})`],
    ['Work order / PO number', d.po || ' '],
    ...(d.invoice ? [['Invoice reference', d.invoice] as [string, string]] : []),
    ['Inspection carried out by', `${d.by} · ${d.date}`],
  ];
  for (const [k, v] of rows) {
    font('bold', 9.8, INK);
    const lines = doc.splitTextToSize(v, CW - 52) as string[];
    font('normal', 9.6, SOFT); text(k, MX, y);
    font('bold', 9.8, INK); text(lines, MX + 52, y, undefined);
    const bottom = y + (lines.length - 1) * 4.6 + 2;
    doc.setDrawColor(154, 166, 179); doc.setLineWidth(0.2); doc.setLineDashPattern([0.5, 0.7], 0); doc.line(MX + 52, bottom, W - MX, bottom); doc.setLineDashPattern([], 0);
    y = bottom + 5.2;
  }
  font('normal', 9.8, SOFT); text('Findings are documented in the accompanying Equipment Inspection Report.', MX, y + 3);

  // Sign-off with the stamp.
  y += 15;
  font('normal', 10.2, INK); text('Regards,', MX, y);
  if (a.stamp) {
    try {
      const p = doc.getImageProperties(a.stamp); const h = 30; const w = (p.width / p.height) * h;
      doc.saveGraphicsState(); doc.setGState(new GState({ opacity: 0.95 }));
      doc.addImage(a.stamp, 'PNG', MX - 2, y + 1, w, h, undefined, 'FAST', -4);
      doc.restoreGraphicsState();
    } catch { /* no stamp */ }
  }
  y += 36;
  font('bold', 10.6, INK); text('Sumit Shah', MX, y);
  font('normal', 9.4, SOFT); text('Authorised Signatory', MX, y + 4.6); text('For Think Health Care and Safety', MX, y + 9.2);

  // Footer.
  doc.setDrawColor(...RULE); doc.setLineWidth(0.25); doc.line(MX, H - 20, W - MX, H - 20);
  font('normal', 7, FAINT); text(`GSTIN 27BAVPS9321N1ZM · MSME UDYAM-MH-26-0129225 · Certificate ${d.no}`, W / 2, H - 15.5, 'center');
  return doc;
}

/** Word-wraps runs of normal / bold text across lines; returns the y after the last line. */
function richParagraph(doc: jsPDF, F: string, runs: [string, boolean][], x: number, y: number, width: number, size: number, lineH: number): number {
  const words: { w: string; bold: boolean }[] = [];
  for (const [t, bold] of runs) for (const part of t.split(/(\s+)/)) if (part) words.push({ w: part, bold });
  let line: typeof words = [], lineW = 0;
  const widthOf = (w: { w: string; bold: boolean }) => { doc.setFont(F, w.bold ? 'bold' : 'normal'); doc.setFontSize(size); return doc.getTextWidth(w.w); };
  const flush = () => {
    let cx = x;
    while (line.length && /^\s+$/.test(line[line.length - 1].w)) line.pop();
    for (const w of line) { doc.setFont(F, w.bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(19, 32, 46); doc.text(w.w, cx, y); cx += doc.getTextWidth(w.w); }
    y += lineH; line = []; lineW = 0;
  };
  for (const w of words) {
    const ww = widthOf(w);
    if (lineW + ww > width && line.length && !/^\s+$/.test(w.w)) flush();
    if (!line.length && /^\s+$/.test(w.w)) continue;
    line.push(w); lineW += ww;
  }
  if (line.length) flush();
  return y;
}
