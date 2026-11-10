/** A visit can have several people going; they are stored as one comma-separated text ("Sumit Shah, Ashish Dalal"). */
export const visitPeople = (s: string | null | undefined): string[] =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export const joinPeople = (names: string[]): string => [...new Set(names.map((n) => n.trim()).filter(Boolean))].join(', ');

/** "Sumit Shah, Ashish Dalal & Shikha Dixit", or first names only: "Sumit, Ashish & Shikha". */
export function peopleLabel(s: string | null | undefined, firstNames = false): string {
  const p = visitPeople(s).map((n) => (firstNames ? n.split(' ')[0] : n));
  return p.length <= 1 ? p[0] ?? '' : `${p.slice(0, -1).join(', ')} & ${p[p.length - 1]}`;
}
