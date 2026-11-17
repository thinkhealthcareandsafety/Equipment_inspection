/**
 * One real photo per product (make and model), shown on every unit of that product.
 * Keys: "<type>||<model>" when the unit has a model (e.g. "wheelchair||superio"), else "<type>|<make>|" for the make.
 */
import type { Asset } from './types.ts';

const MAKER_NOISE = /\b(pvt|private|ltd|limited|llp|co|company|india|rehabilitation aids|healthcare|industries|engineering)\b\.?|\(india\)/g;
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/&/g, ' ').replace(MAKER_NOISE, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
/** Models known under more than one name: Vissco sells the Superio as SKU 2966 (removable wheels) and 2967 (fixed). */
const MODEL_ALIASES: Record<string, string> = { 'sku 2966': 'superio', '2966': 'superio', 'sku 2967': 'superio', '2967': 'superio', 'superio aluminium': 'superio' };
const model = (s: string | null | undefined) => { const m = norm(s); return MODEL_ALIASES[m] ?? m; };

type ProductOf = Pick<Asset, 'equipmentType' | 'manufacturer' | 'model'>;

/** Photo keys to look for, best first. Empty when neither make nor model is known. */
export function productKeys(a: ProductOf): string[] {
  const t = a.equipmentType, mo = model(a.model), mk = norm(a.manufacturer);
  return [mo ? `${t}||${mo}` : '', mk ? `${t}|${mk}|` : ''].filter(Boolean);
}

/** "Vissco Superio", "Karma Fighter", "Fast Cure": how the product is named on screen. */
export function productLabel(a: ProductOf): string {
  const maker = (a.manufacturer ?? '').replace(/\b(pvt\.?|private|ltd\.?|limited|\(india\))/gi, '').replace(/\s+(rehabilitation aids|healthcare)\b/gi, '').replace(/[\s.,]+$/, '').trim();
  const mo = model(a.model);
  const name = mo === 'superio' ? 'Superio' : (a.model ?? '').trim();
  return [maker.split(/\s+/).slice(0, 3).join(' '), name].filter(Boolean).join(' ');
}

export const isProductKey = (k: string) => /^(wheelchair|scoop_stretcher|folding_stretcher)\|[a-z0-9 ]*\|[a-z0-9 ]*$/.test(k) && k.split('|').some((x, i) => i > 0 && x);
