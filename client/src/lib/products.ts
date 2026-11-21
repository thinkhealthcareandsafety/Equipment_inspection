/**
 * Real product photos (one per make / model, e.g. "Vissco Superio"), shown instead of the drawn picture on every unit
 * of that product. The list is small; it is kept in memory and in localStorage so pictures show offline too.
 */
import { useEffect, useState } from 'react';
import { productKeys, productLabel, uuid, type Asset } from '@think/shared';
import { api, deviceId } from './api.ts';

type Entry = { key: string; label: string; v: number };
const KEY = 'think.productPhotos';
let list: Entry[] = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Entry[]; } catch { return []; } })();
const subs = new Set<(l: Entry[]) => void>();
let loading: Promise<void> | null = null;
const publish = (l: Entry[]) => { list = l; try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private mode */ } subs.forEach((s) => s(l)); };

export function refreshProductPhotos(): Promise<void> {
  loading ??= api<Entry[]>('/product-photos').then(publish).catch(() => {}).finally(() => { loading = null; });
  return loading;
}

const urlOf = (e: Entry) => `/api/product-photo?k=${encodeURIComponent(e.key)}&v=${e.v}`;

/** The photo for a unit, or null when its product has none yet. */
export function productPhotoFor(a: Pick<Asset, 'equipmentType' | 'manufacturer' | 'model'>, l: Entry[] = list): string | null {
  for (const k of productKeys(a)) { const e = l.find((x) => x.key === k); if (e) return urlOf(e); }
  return null;
}

/** The photo URL saved under one product key, if any (for the PDF report). */
export async function productPhotoUrlByKey(key: string): Promise<string | null> {
  await refreshProductPhotos();
  const e = list.find((x) => x.key === key);
  return e ? urlOf(e) : null;
}

let asked = false;
export function useProductPhotos(): Entry[] {
  const [l, setL] = useState(list);
  useEffect(() => { subs.add(setL); if (!asked) { asked = true; void refreshProductPhotos(); } return () => { subs.delete(setL); }; }, []);
  return l;
}

/** Shrinks a camera photo to at most 900 px on the long side (JPEG), so it loads fast everywhere. */
async function shrink(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.86).split(',')[1];
}

/** Saves a photo for this unit's product (the model when known, else the make). Needs a connection. */
export async function uploadProductPhoto(a: Pick<Asset, 'equipmentType' | 'manufacturer' | 'model'>, file: Blob): Promise<string> {
  const key = productKeys(a)[0];
  if (!key) throw new Error('Add the make or model of this unit first');
  const data = await shrink(file);
  const r = await api<{ results: { ok: boolean; error?: string }[] }>('/sync/push', {
    method: 'POST', json: { deviceId: deviceId(), ops: [{ opId: `product-photo-${uuid()}`, type: 'product.photo', payload: { key, label: productLabel(a), mime: 'image/jpeg', data } }] },
  });
  if (!r.results[0]?.ok) throw new Error(r.results[0]?.error || 'Could not save the photo');
  await refreshProductPhotos();
  return productLabel(a);
}
