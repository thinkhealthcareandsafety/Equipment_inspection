/**
 * A small still map with a pin, built from a few OpenStreetMap tiles (no iframe, no key), for the site card.
 * Tiles are drawn at half size so they stay sharp on phone screens.
 */
export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const TILE_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

const TS = 128; // css px per tile (256 px images, so 2× sharp)

export function MiniMap({ lat, lng, size = 64, zoom = 15, className = '' }: { lat: number; lng: number; size?: number; zoom?: number; className?: string }) {
  const n = 2 ** zoom;
  const gx = ((lng + 180) / 360) * n * TS;
  const r = (lat * Math.PI) / 180;
  const gy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * TS;
  const left = gx - size / 2, top = gy - size / 2;
  const tiles: { x: number; y: number }[] = [];
  for (let x = Math.floor(left / TS); x <= Math.floor((left + size) / TS); x++)
    for (let y = Math.floor(top / TS); y <= Math.floor((top + size) / TS); y++) tiles.push({ x, y });
  return (
    <span aria-hidden className={`relative block shrink-0 overflow-hidden bg-[#f2efe9] ${className}`} style={{ width: size, height: size }}>
      {tiles.map((t) => (
        <img key={`${t.x}-${t.y}`} src={TILE_URL.replace('{z}', String(zoom)).replace('{x}', String(t.x)).replace('{y}', String(t.y))} alt="" width={TS} height={TS}
          loading="lazy" draggable={false} className="absolute max-w-none select-none" style={{ left: t.x * TS - left, top: t.y * TS - top, width: TS, height: TS }} />
      ))}
      <svg viewBox="0 0 24 32" className="absolute left-1/2 top-1/2 h-[26px] w-[20px] -translate-x-1/2 -translate-y-full drop-shadow-[0_1px_1.5px_rgb(0_0_0/0.35)]">
        <path d="M12 0C5.4 0 0 5.2 0 11.7 0 20.4 12 32 12 32s12-11.6 12-20.3C24 5.2 18.6 0 12 0Z" fill="#e5484d" />
        <circle cx="12" cy="11.5" r="4.4" fill="#fff" />
      </svg>
      <span className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)]" />
    </span>
  );
}
