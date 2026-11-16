/**
 * The team's planned visits as a calendar feed (iCalendar). Subscribe to the link once in Zoho Calendar, Google
 * Calendar or the phone's calendar; planned, moved and cancelled visits then follow on their own.
 * The link carries a key made from the access code, so changing ACCESS_CODE also changes the link.
 */
import { createHash } from 'node:crypto';
import { needsInspection, placeUrl, type Asset, type SiteContact, type SiteGeo } from '@think/shared';
import type { Queryable } from '../db.ts';
import { config } from '../config.ts';

export const calendarKey = () => createHash('sha256').update(`think-inspect-calendar:${config.accessCode}`).digest('hex').slice(0, 24);
export const calendarUrl = (base = config.appUrl) => `${base}/api/calendar/${calendarKey()}.ics`;

const text = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lines longer than 75 bytes are folded, as the format requires. */
const fold = (line: string) => {
  const out: string[] = []; let cur = ''; let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
};
const ymd = (iso: string) => iso.replace(/-/g, '');
const dayAfter = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + 1)).toISOString().slice(0, 10);

export async function calendarFeed(q: Queryable): Promise<string> {
  const from = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
  const visits = (await q.query<Record<string, any>>(
    `SELECT v.id, v.building_id, v.visit_date, v.inspector, v.note, v.updated_at, b.name, b.city, b.address, b.geo, b.contacts
     FROM visits v JOIN buildings b ON b.id = v.building_id
     WHERE v.status = 'planned' AND v.visit_date >= $1 ORDER BY v.visit_date`, [from])).rows;
  const ids = [...new Set(visits.map((v) => v.building_id as string))];
  const assets = ids.length ? (await q.query<Record<string, any>>(
    `SELECT building_id, status, last_inspection_date FROM assets WHERE building_id = ANY($1::uuid[]) AND status <> 'removed'`, [ids])).rows : [];
  const units = new Map<string, { total: number; todo: number }>();
  for (const a of assets) {
    const u = units.get(a.building_id) ?? { total: 0, todo: 0 };
    u.total++;
    if (needsInspection({ status: a.status, lastInspectionDate: a.last_inspection_date } as Asset)) u.todo++;
    units.set(a.building_id, u);
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Think Healthcare and Safety//Think Inspect//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Think Inspect visits', 'X-WR-TIMEZONE:Asia/Kolkata', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ];
  for (const v of visits) {
    const u = units.get(v.building_id) ?? { total: 0, todo: 0 };
    const who = String(v.inspector || '').split(/\s*[,;]\s*/).filter(Boolean).join(', ');
    const contact = ((v.contacts ?? []) as SiteContact[]).find((c) => c.phone);
    const site = `${v.name}, ${v.city}`;
    const map = placeUrl(v.geo as SiteGeo | null, [v.name, v.address || v.city].filter(Boolean).join(', '));
    const desc = [
      `Site: ${site}`,
      `Who: ${who || 'not decided yet'}`,
      `Units: ${u.todo} of ${u.total} still to inspect`,
      ...(contact ? [`Site contact: ${contact.name}${contact.role ? ` (${contact.role})` : ''} ${contact.phone}`] : []),
      ...(v.address ? [`Address: ${v.address}`] : []),
      ...(v.note ? [`Note: ${v.note}`] : []),
      `Map: ${map}`,
      `Open the site: ${config.appUrl}/sites/${v.building_id}`,
    ].join('\n');
    const modified = new Date(v.updated_at).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    lines.push('BEGIN:VEVENT',
      `UID:visit-${v.id}@think-inspect-feed`, `DTSTAMP:${stamp}`, `LAST-MODIFIED:${modified}`,
      `DTSTART;VALUE=DATE:${ymd(v.visit_date)}`, `DTEND;VALUE=DATE:${ymd(dayAfter(v.visit_date))}`,
      `SUMMARY:${text(`Inspection: ${v.name} (${v.city})${who ? ` · ${who}` : ''}`)}`,
      `LOCATION:${text(v.address ? `${v.address}` : site)}`,
      `DESCRIPTION:${text(desc)}`, `URL:${config.appUrl}/sites/${v.building_id}`,
      'TRANSP:TRANSPARENT', 'STATUS:CONFIRMED',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text(`Inspection tomorrow: ${v.name}`)}`, 'TRIGGER:-PT15H', 'END:VALARM',
      'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
