/**
 * Signed WCCs come back by email (Sagar, 1 Dec 2026: "we send the WCC to the client, then he signs and sends it back").
 * The WCC goes out from the team Gmail with the subject "Work Completion Certificate – <site>, <city> – for signature".
 * This reads that inbox (IMAP, same login as SMTP_URL, read-only) for replies from someone else that carry a PDF or a
 * photo, and keeps the attachment as that site-quarter's signed WCC. Runs with the nightly sync and from the Billing page.
 */
import type { Queryable } from '../db.ts';
import { config } from '../config.ts';
import { saveQuarterDoc } from './billing.ts';

interface Pending { contract_id: string; quarter_key: string; wcc_sent_on: string; site: string; city: string }
interface Node { part?: string; type?: string; disposition?: string; dispositionParameters?: Record<string, string>; parameters?: Record<string, string>; childNodes?: Node[] }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function attachments(n: Node | undefined, out: { part: string; type: string; name: string }[] = []) {
  if (!n) return out;
  const name = n.dispositionParameters?.filename ?? n.parameters?.name ?? '';
  const type = (n.type ?? '').toLowerCase();
  if (n.part && (type === 'application/pdf' || /^image\/(png|jpe?g)$/.test(type)) && (n.disposition === 'attachment' || name)) out.push({ part: n.part, type, name: name || `signed.${type.split('/')[1]}` });
  for (const c of n.childNodes ?? []) attachments(c, out);
  return out;
}

export async function collectSignedWccs(db: Queryable): Promise<{ checked: number; saved: string[] }> {
  if (!config.smtpUrl) return { checked: 0, saved: [] };
  const pending = (await db.query<Pending>(
    `SELECT q.contract_id, q.quarter_key, q.wcc_sent_on, b.name site, b.city FROM contract_quarters q
       JOIN contracts c ON c.id = q.contract_id JOIN buildings b ON b.id = COALESCE(c.building_override, c.building_id)
     WHERE q.wcc_sent_on IS NOT NULL AND q.wcc_signed_on IS NULL`)).rows;
  if (!pending.length) return { checked: 0, saved: [] };
  const u = new URL(config.smtpUrl);
  const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
  const host = u.hostname.replace(/^smtp\./, 'imap.');
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({ host, port: 993, secure: true, auth: { user, pass }, logger: false });
  const saved: string[] = [];
  let checked = 0;
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const since = new Date(pending.map((p) => p.wcc_sent_on).sort()[0]);
    const uids = (await client.search({ since, subject: 'Work Completion Certificate' }, { uid: true })) || [];
    const found: { uid: number; date: Date; subject: string; parts: ReturnType<typeof attachments> }[] = [];
    if (uids.length) {
      for await (const m of client.fetch(uids, { envelope: true, bodyStructure: true }, { uid: true })) {
        checked++;
        const from = m.envelope?.from?.[0]?.address?.toLowerCase() ?? '';
        if (!from || from === user.toLowerCase()) continue; // our own sent copy
        const parts = attachments(m.bodyStructure as Node);
        if (parts.length) found.push({ uid: m.uid, date: m.envelope?.date ?? new Date(), subject: m.envelope?.subject ?? '', parts });
      }
    }
    for (const p of pending) {
      // The newest reply about this site, after the WCC went out.
      const key = norm(`${p.site} ${p.city}`);
      const hit = found.filter((f) => norm(f.subject).includes(key) && f.date >= new Date(p.wcc_sent_on)).sort((a, b) => +b.date - +a.date)[0];
      if (!hit) continue;
      // Prefer the file that is not our own WCC / report name (the client's scan), else the first one.
      const part = hit.parts.find((x) => !/Equipment Inspection Report/i.test(x.name) && !/^[^/]*Work Completion Certificate\.pdf$/i.test(x.name)) ?? hit.parts.find((x) => !/Equipment Inspection Report/i.test(x.name)) ?? hit.parts[0];
      const { content } = await client.download(String(hit.uid), part.part, { uid: true });
      const chunks: Buffer[] = []; for await (const c of content) chunks.push(Buffer.from(c));
      await saveQuarterDoc(db, p.contract_id, p.quarter_key, 'wcc_signed', { name: part.name, mime: part.type, data: Buffer.concat(chunks) }, { id: '00000000-0000-4000-8000-000000000001', name: 'From email' });
      saved.push(`${p.site} ${p.quarter_key}`);
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return { checked, saved };
}
