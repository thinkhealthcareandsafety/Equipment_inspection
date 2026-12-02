/**
 * Zoho Books, read for contracts and invoices (billing pipeline, 1 Dec 2026). A Self Client in the Zoho API console
 * (India data centre) with scopes ZohoBooks.salesorders.READ, invoices.CREATE/READ/UPDATE, contacts.READ.
 * Env: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_BOOKS_ORG_ID. The access token (1 hour) is kept in memory.
 */
const ACCOUNTS = 'https://accounts.zoho.in';
const API = 'https://www.zohoapis.in/books/v3';

let cached: { token: string; until: number } | null = null;

export const zohoConfigured = () =>
  !!(process.env.ZOHO_CLIENT_ID && process.env.ZOHO_CLIENT_SECRET && process.env.ZOHO_REFRESH_TOKEN && process.env.ZOHO_BOOKS_ORG_ID);

async function accessToken(): Promise<string> {
  if (cached && cached.until > Date.now() + 60_000) return cached.token;
  const body = new URLSearchParams({
    refresh_token: process.env.ZOHO_REFRESH_TOKEN ?? '', client_id: process.env.ZOHO_CLIENT_ID ?? '',
    client_secret: process.env.ZOHO_CLIENT_SECRET ?? '', grant_type: 'refresh_token',
  });
  const r = (await (await fetch(`${ACCOUNTS}/oauth/v2/token`, { method: 'POST', body })).json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!r.access_token) throw new Error(`Zoho sign-in failed: ${r.error ?? 'no token'}`);
  cached = { token: r.access_token, until: Date.now() + (r.expires_in ?? 3600) * 1000 };
  return cached.token;
}

/** GET a Books endpoint, e.g. books('/salesorders', { item_id }). Throws with Zoho's message when it says no. */
export async function books<T = Record<string, unknown>>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  const q = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID ?? '', ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const res = await fetch(`${API}${path}?${q}`, { headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}` } });
  const j = (await res.json()) as T & { code?: number; message?: string };
  if (!res.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho Books ${path}: ${j.message ?? res.status}`);
  return j;
}

/** Every page of a Books list, e.g. pages('/invoices', 'invoices', { item_id }). */
export async function pages<T>(path: string, key: string, params: Record<string, string | number> = {}): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 50; page++) {
    const j = await books<Record<string, unknown>>(path, { ...params, page, per_page: 200 });
    out.push(...((j[key] as T[]) ?? []));
    if (!(j.page_context as { has_more_page?: boolean } | undefined)?.has_more_page) break;
  }
  return out;
}

/** POST JSON to Books (e.g. create an invoice). */
export async function booksPost<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const q = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID ?? '' });
  const res = await fetch(`${API}${path}?${q}`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}`, 'Content-Type': 'application/json' },
  });
  const j = (await res.json()) as T & { code?: number; message?: string };
  if (!res.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho Books ${path}: ${j.message ?? res.status}`);
  return j;
}

/** Attach a file to an invoice (one file per call). */
export async function attachToInvoice(invoiceId: string, fileName: string, mime: string, data: Uint8Array) {
  const q = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID ?? '', can_send_in_email: 'true' });
  const form = new FormData();
  form.append('attachment', new Blob([new Uint8Array(data)], { type: mime }), fileName);
  const res = await fetch(`${API}/invoices/${invoiceId}/attachment?${q}`, { method: 'POST', body: form, headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}` } });
  const j = (await res.json()) as { code?: number; message?: string };
  if (!res.ok || (j.code !== undefined && j.code !== 0)) throw new Error(`Zoho attachment ${fileName}: ${j.message ?? res.status}`);
}

/** A file kept on a Books record (e.g. an invoice attachment), with its type. */
export async function booksFile(path: string): Promise<{ data: Uint8Array; type: string }> {
  const q = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID ?? '' });
  const res = await fetch(`${API}${path}?${q}`, { headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}` } });
  if (!res.ok) throw new Error(`Zoho Books file ${path}: ${res.status}`);
  return { data: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') ?? 'application/octet-stream' };
}

/** A Books document as PDF bytes, e.g. booksPdf('/invoices/123'). */
export async function booksPdf(path: string): Promise<Uint8Array> {
  const q = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID ?? '', accept: 'pdf' });
  const res = await fetch(`${API}${path}?${q}`, { headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}` } });
  if (!res.ok) throw new Error(`Zoho Books PDF ${path}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
