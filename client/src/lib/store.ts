/** All writes go through here: local DB first, then the sync outbox. */
import {
  applyDerivedResult, assetAfterInspection, DEFAULT_TEMPLATES, emptyChecks, emptyFunctionalTest, lockMessage, needsInspection,
  nextQuarterDue, normalizeFunctionalTest, parseMapsCoords, parseMapsPlace, quarterLock, REVIEW_REQUIRED, todayISO, uuid, type SiteGeo,
  type Asset, type Building, type ChecklistTemplate, type EquipmentType, type Inspection, type InspectionEvent, type Signature, type SiteContact,
  type TeamMember, type User, type Visit, type SiteDocument, DOCUMENT_MAX_BYTES, DOCUMENT_TYPES,
} from '@think/shared';
import { db } from './db.ts';
import { getSession } from './api.ts';
import { compressImage } from './image.ts';
import { enqueue } from './sync.ts';
import { floorLabel } from '@think/shared';
import type { DataFlag } from '@think/shared';

export async function templateFor(id: EquipmentType): Promise<ChecklistTemplate> {
  const all = await db.templates.where('id').equals(id).toArray();
  return all.sort((a, b) => b.version - a.version)[0] ?? DEFAULT_TEMPLATES[id];
}

async function technicianName(user: User): Promise<string> {
  if (user.teamMemberId) {
    const m = await db.team.get(user.teamMemberId);
    if (m?.active) return m.name;
  }
  return user.name && user.name !== 'Team' ? user.name : '';
}

export async function createInspection(asset: Asset, user: User, opts: { kind?: 'routine' | 'retest'; retestOf?: string | null } = {}): Promise<string> {
  // One inspection per unit per quarter (a failed unit can always be re-tested after repair).
  const lock = quarterLock(asset);
  if (lock && opts.kind !== 'retest') throw new Error(lockMessage(asset.assetTag, lock));
  const t = await templateFor(asset.equipmentType);
  const [building, client, floor, location_] = await Promise.all([
    db.buildings.get(asset.buildingId), db.clients.get(asset.clientId),
    asset.floorId ? db.floors.get(asset.floorId) : undefined, asset.locationId ? db.locations.get(asset.locationId) : undefined,
  ]);
  const today = todayISO();
  const tech = await technicianName(user);
  // Floor not recorded yet: reuse the location this inspector entered at the same site today (they work floor by floor).
  let location = [floorLabel(floor), location_?.name].filter(Boolean).join(' · ');
  if (!location) {
    const recent = (await db.inspections.where('buildingId').equals(asset.buildingId).toArray())
      .filter((i) => i.createdBy === user.id && i.header.inspectionDate === today && i.header.siteLocationDepartment)
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))[0];
    location = recent?.header.siteLocationDepartment ?? '';
  }
  const now = new Date().toISOString();
  const insp: Inspection = {
    id: uuid(), clientId: asset.clientId, buildingId: asset.buildingId, assetId: asset.id,
    templateId: t.id, templateVersion: t.version, kind: opts.kind ?? 'routine', retestOf: opts.retestOf ?? null, status: 'draft',
    header: {
      customerSite: [building?.name, building?.city].filter(Boolean).join(' '),
      equipmentAssetId: asset.assetTag,
      inspectionDate: today,
      technician: tech,
      customerOrganization: client?.name ?? '',
      siteLocationDepartment: location,
      equipmentType: asset.equipmentType,
      manufacturer: asset.manufacturer ?? '',
      model: asset.model ?? '',
      serialNumber: asset.serialNumber ?? '',
      installDate: asset.installDate ?? '',
      previousMaintenanceDate: asset.lastInspectionDate ?? asset.previousMaintenanceDate ?? '',
      nextDueDate: nextQuarterDue(today),
      inspectionPerformedBy: tech,
    },
    checks: emptyChecks(t),
    functionalTest: emptyFunctionalTest(),
    result: { allPassed: false, defectsIdentified: false, retestRequired: false, retestManual: false, correctiveActionRef: '', overall: null, overallReason: '' },
    technicianSignature: null, reviewerSignature: null, reviewerComment: '',
    createdBy: user.id, createdAt: now, updatedAt: now, rev: 0,
    events: [{ at: now, by: user.id, byName: user.name, action: opts.kind === 'retest' ? 'retest.start' : 'create', offline: !navigator.onLine }],
  };
  await db.inspections.put(insp);
  await enqueue({ type: 'inspection.upsert', entityId: insp.id, payload: { inspection: insp, baseRev: null } }, true);
  return insp.id;
}

/** Field-level change log. Consecutive edits to the same text field within a minute collapse into one event. */
function diffEvents(prev: Inspection, next: Inspection, user: User): InspectionEvent[] {
  const events = [...prev.events];
  const at = new Date().toISOString();
  const push = (action: string, field: string, from: unknown, to: unknown) => {
    if (JSON.stringify(from) === JSON.stringify(to)) return;
    const last = events.at(-1);
    if (last && last.by === user.id && last.field === field && Date.parse(at) - Date.parse(last.at) < 60_000) {
      events[events.length - 1] = { ...last, at, to };
      return;
    }
    events.push({ at, by: user.id, byName: user.name, action, field, from, to, offline: !navigator.onLine });
  };
  for (const k of Object.keys(next.header) as (keyof Inspection['header'])[]) push('header', `header.${k}`, prev.header[k], next.header[k]);
  next.checks.forEach((c) => {
    const p = prev.checks.find((x) => x.no === c.no);
    push('check', `checks.${c.no}.status`, p?.status, c.status);
    push('check', `checks.${c.no}.remark`, p?.remark, c.remark);
    push('check', `checks.${c.no}.measurement`, p?.measurement, c.measurement);
    push('check', `checks.${c.no}.photos`, p?.photoIds.length, c.photoIds.length);
  });
  for (const k of Object.keys(next.functionalTest) as (keyof Inspection['functionalTest'])[])
    push('test', `functionalTest.${k}`, prev.functionalTest[k], next.functionalTest[k]);
  push('result', 'result.retestManual', prev.result.retestManual, next.result.retestManual);
  push('result', 'result.correctiveActionRef', prev.result.correctiveActionRef, next.result.correctiveActionRef);
  return events;
}

export async function saveInspection(next: Inspection, user: User, extraEvent?: Omit<InspectionEvent, 'at' | 'by' | 'byName'>) {
  const prev = await db.inspections.get(next.id);
  if (!prev) throw new Error('Inspection not found on this device');
  if (prev.status === 'finalized') throw new Error('This inspection is finalised and locked');
  const t = await templateFor(next.templateId);
  const functionalTest = normalizeFunctionalTest(next.functionalTest, next.checks, t);
  let doc: Inspection = { ...next, functionalTest, updatedAt: new Date().toISOString() };
  doc.result = applyDerivedResult(t, doc);
  doc.events = diffEvents(prev, doc, user);
  if (extraEvent) doc.events.push({ ...extraEvent, at: new Date().toISOString(), by: user.id, byName: user.name, offline: !navigator.onLine });
  await db.inspections.put(doc);
  await enqueue({ type: 'inspection.upsert', entityId: doc.id, payload: { inspection: doc, baseRev: prev.rev || null } }, true);
  return doc;
}

export async function submitInspection(insp: Inspection, signature: Signature, user: User) {
  const status = REVIEW_REQUIRED ? 'submitted' : 'finalized';
  const doc = await saveInspection({ ...insp, status, technicianSignature: signature }, user,
    { action: 'submit', to: status });
  // Apply the asset consequence locally straight away so the floor view is right even offline.
  const asset = await db.assets.get(insp.assetId);
  if (asset) {
    const t = await templateFor(insp.templateId);
    await db.assets.update(asset.id, { ...assetAfterInspection(t, asset, doc), updatedAt: new Date().toISOString() });
  }
  return doc;
}

export async function reviewInspection(insp: Inspection, user: User, decision: { finalize: true; signature: Signature } | { finalize: false; comment: string }) {
  const doc: Inspection = decision.finalize
    ? { ...insp, status: 'finalized', reviewerSignature: decision.signature }
    : { ...insp, status: 'returned', reviewerComment: decision.comment };
  doc.events = [...insp.events, { at: new Date().toISOString(), by: user.id, byName: user.name, action: decision.finalize ? 'finalize' : 'return',
    to: decision.finalize ? 'finalized' : decision.comment, offline: !navigator.onLine }];
  doc.updatedAt = new Date().toISOString();
  await db.inspections.put(doc);
  await enqueue({ type: 'inspection.upsert', entityId: doc.id, payload: { inspection: doc, baseRev: insp.rev || null } }, true);
}

export async function addPhoto(insp: Inspection, checkNo: number | null, blob: Blob, user: User) {
  const id = uuid();
  await db.photos.put({ id, inspectionId: insp.id, checkNo, mime: blob.type || 'image/jpeg', caption: '', createdAt: new Date().toISOString(),
    createdBy: user.id, blob, synced: false });
  await enqueue({ type: 'photo.put', entityId: id, payload: null });
  return id;
}

export async function updateAsset(asset: Asset, patch: Partial<Pick<Asset, 'floorId' | 'locationId' | 'serialNumber' | 'manufacturer' | 'model' | 'installDate' | 'assetTag' | 'status'>>) {
  const flags = new Set(asset.dataFlags);
  const next = { ...asset, ...patch };
  if (next.floorId) flags.delete('FLOOR_UNASSIGNED'); else flags.add('FLOOR_UNASSIGNED');
  if (next.serialNumber) flags.delete('SERIAL_MISSING');
  if (next.manufacturer) { flags.delete('MAKE_UNKNOWN'); flags.delete('MAKE_AMBIGUOUS'); }
  if (next.model) flags.delete('MODEL_UNKNOWN');
  await db.assets.put({ ...next, dataFlags: [...flags], updatedAt: new Date().toISOString() });
  await enqueue({ type: 'asset.update', entityId: asset.id, payload: { id: asset.id, patch } });
}

export async function upsertFloor(f: { id?: string; buildingId: string; clientId: string; name: string; sortOrder: number; block?: string | null; deleted?: boolean }) {
  const id = f.id ?? uuid();
  const block = f.block?.trim() || null;
  if (f.deleted) await db.floors.delete(id); else await db.floors.put({ id, buildingId: f.buildingId, clientId: f.clientId, name: f.name, sortOrder: f.sortOrder, block });
  await enqueue({ type: 'floor.upsert', entityId: id, payload: { ...f, block, id } });
  return id;
}

export async function upsertLocation(l: { id?: string; floorId: string; buildingId: string; clientId: string; name: string; deleted?: boolean }) {
  const id = l.id ?? uuid();
  if (l.deleted) await db.locations.delete(id); else await db.locations.put({ id, floorId: l.floorId, buildingId: l.buildingId, clientId: l.clientId, name: l.name });
  await enqueue({ type: 'location.upsert', entityId: id, payload: { ...l, id } });
  return id;
}

export async function saveTeamMember(m: Partial<TeamMember> & { name: string }) {
  const doc: TeamMember = { id: m.id ?? uuid(), name: m.name.trim(), designation: m.designation ?? 'Inspector', phone: m.phone ?? null,
    email: m.email ?? null, active: m.active ?? true };
  await db.team.put(doc);
  await enqueue({ type: 'team.upsert', entityId: doc.id, payload: doc });
  return doc;
}

export async function removeTeamMember(m: TeamMember) {
  await saveTeamMember({ ...m, active: false });
}

/** Opens the user's open draft for this asset, or starts one (a re-test when the asset is failed). */
/** Throws away an unfinished inspection on every device (kept on the server as 'discarded'). */
export async function discardInspection(insp: Inspection, user: User) {
  if (insp.status !== 'draft' && insp.status !== 'returned') throw new Error('Only unfinished inspections can be discarded.');
  const doc: Inspection = {
    ...insp, status: 'discarded', updatedAt: new Date().toISOString(),
    events: [...insp.events, { at: new Date().toISOString(), by: user.id, byName: user.name, action: 'discard', to: 'discarded', offline: !navigator.onLine }],
  };
  await db.inspections.put(doc);
  await enqueue({ type: 'inspection.upsert', entityId: doc.id, payload: { inspection: doc, baseRev: insp.rev || null } }, true);
}

export async function openOrCreateInspection(asset: Asset, user: User): Promise<string> {
  const draft = await db.inspections.where('assetId').equals(asset.id)
    .filter((i) => (i.status === 'draft' || i.status === 'returned') && i.createdBy === user.id).first();
  if (draft) return draft.id;
  const needsRetest = (asset.status === 'out_of_service' || asset.status === 'retest_required') && asset.lastInspectionId;
  return createInspection(asset, user, needsRetest ? { kind: 'retest', retestOf: asset.lastInspectionId } : {});
}

/** The next unit on the same floor that still needs inspecting this quarter, so inspectors can work a floor without going back to the list. */
export async function nextDueOnFloor(current: Asset): Promise<Asset | null> {
  const all = await db.assets.where('buildingId').equals(current.buildingId).toArray();
  const due = all.filter((a) => a.id !== current.id && needsInspection(a));
  const sameFloor = due.filter((a) => (a.floorId ?? null) === (current.floorId ?? null));
  // Units whose floor is not recorded yet still need inspecting, so they follow once this floor is done.
  const pool = sameFloor.length ? sameFloor : due.filter((a) => !a.floorId);
  // Same product first, so a walk through the wheelchairs stays on wheelchairs.
  return pool.sort((a, b) => Number(b.equipmentType === current.equipmentType) - Number(a.equipmentType === current.equipmentType)
    || a.assetTag.localeCompare(b.assetTag, undefined, { numeric: true }))[0] ?? null;
}

/** Plans (or re-plans) a visit to a site. Everyone sees it after the next sync. */
export async function saveVisit(v: Pick<Visit, 'buildingId' | 'clientId' | 'date' | 'time' | 'inspector' | 'note'> & { id?: string }, user: User): Promise<Visit> {
  const prev = v.id ? await db.visits.get(v.id) : undefined;
  const doc: Visit = {
    id: v.id ?? uuid(), clientId: v.clientId, buildingId: v.buildingId, date: v.date, time: v.time ?? '', inspector: v.inspector.trim(), note: v.note.trim(),
    status: 'planned', createdBy: prev?.createdBy ?? user.id, createdByName: prev?.createdByName ?? user.name, updatedAt: new Date().toISOString(),
  };
  await db.visits.put(doc);
  await enqueue({ type: 'visit.upsert', entityId: doc.id, payload: doc }, true);
  return doc;
}

export async function cancelVisit(v: Visit) {
  const doc: Visit = { ...v, status: 'cancelled', updatedAt: new Date().toISOString() };
  await db.visits.put(doc);
  await enqueue({ type: 'visit.upsert', entityId: doc.id, payload: doc }, true);
}

/** Closes a site for now (hidden from lists, nothing deleted), or reopens it. */
export async function setSiteClosed(building: Building, closed: boolean) {
  await db.buildings.update(building.id, { closed });
  await enqueue({ type: 'building.closed', entityId: building.id, payload: { id: building.id, closed } }, true);
}

/** Replaces the site's contact list (name, phone, role). */
export async function saveSiteContacts(building: Building, contacts: SiteContact[]) {
  const clean = contacts.map((c) => ({ id: c.id || uuid(), name: c.name.trim(), phone: c.phone.trim(), role: c.role.trim(), ...(c.email?.trim() ? { email: c.email.trim() } : {}) }))
    .filter((c) => c.name);
  await db.buildings.update(building.id, { contacts: clean });
  await enqueue({ type: 'building.contacts', entityId: building.id, payload: { id: building.id, contacts: clean } }, true);
}

export interface SiteLocationInput { mapsUrl: string; address: string; placement: string }

/** Saves where a site is. The pin is read from the Google Maps link here when it can be; a short link is read by the server. */
export async function saveSiteLocation(building: Building, input: SiteLocationInput) {
  const mapsUrl = input.mapsUrl.trim();
  const address = input.address.trim();
  const placement = input.placement.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  const linkChanged = mapsUrl !== (building.geo?.mapsUrl ?? '');
  const pin = parseMapsCoords(mapsUrl);
  const prev = building.geo;
  const geo: SiteGeo | null = mapsUrl || address
    ? linkChanged || !prev
      ? { lat: pin?.lat ?? null, lng: pin?.lng ?? null, query: parseMapsPlace(mapsUrl) || address, mapsUrl: mapsUrl || null, exact: !!pin }
      : { ...prev, query: prev.exact ? prev.query : parseMapsPlace(mapsUrl) || address || prev.query }
    : null;
  await db.buildings.update(building.id, { geo, address: address || null, placement: placement || null });
  await enqueue({ type: 'building.location', entityId: building.id, payload: {
    id: building.id, mapsUrl: mapsUrl || null, address, placement, query: geo?.query ?? '', lat: geo?.lat ?? null, lng: geo?.lng ?? null, exact: geo?.exact ?? false, geo,
  } }, true);
}

/**
 * Cancels a signed inspection made by mistake. The PIN is the app access code, typed again now.
 * The unit goes back to its previous signed inspection (or to never inspected) straight away on this
 * device; the server does the same and its answer replaces this.
 */
export async function voidInspection(insp: Inspection, reason: string, pin: string) {
  if (pin.trim() !== (getSession()?.token ?? '')) throw new Error('That PIN is not right');
  const why = reason.trim();
  if (why.length < 3) throw new Error('Say why the inspection is cancelled');
  const now = new Date().toISOString();
  const user = getSession()?.user;
  await db.inspections.put({ ...insp, status: 'discarded', updatedAt: now,
    events: [...(insp.events ?? []), { at: now, by: user?.id ?? '', byName: user?.name ?? '', action: 'void', from: insp.status, to: why }] });
  const asset = await db.assets.get(insp.assetId);
  if (asset && asset.lastInspectionId === insp.id) {
    const prev = (await db.inspections.where('assetId').equals(asset.id)
      .filter((i) => i.id !== insp.id && (i.status === 'finalized' || i.status === 'submitted')).toArray())
      .sort((a, b) => b.header.inspectionDate.localeCompare(a.header.inspectionDate) || b.createdAt.localeCompare(a.createdAt))[0];
    if (prev) {
      const t = await templateFor(prev.templateId);
      await db.assets.put({ ...asset, ...assetAfterInspection(t, { ...asset, lastInspectionDate: null, previousMaintenanceDate: prev.header.previousMaintenanceDate || null }, prev) });
    } else {
      const replaced = asset.dataFlags.includes('TAKEN_FOR_REPLACEMENT');
      await db.assets.put({ ...asset, status: replaced ? 'out_of_service' : 'in_service', statusReason: replaced ? 'Inventory notes this unit was taken for replacement' : null,
        openDefects: [], lastInspectionId: null, lastInspectionDate: null, lastResult: null, nextDueDate: null, previousMaintenanceDate: insp.header.previousMaintenanceDate || null });
    }
  }
  await enqueue({ type: 'inspection.void', entityId: insp.id, payload: { id: insp.id, reason: why, pin: pin.trim() } }, true);
}

/** Next free asset ID for a type at a site, e.g. JLL-PARA-WC-003, following the site's existing IDs. */
export function nextAssetTag(siteAssets: Pick<Asset, 'assetTag' | 'equipmentType'>[], type: EquipmentType, siteCode: string, clientCode = 'JLL'): string {
  const code = type === 'wheelchair' ? 'WC' : type === 'scoop_stretcher' ? 'SS' : 'FS';
  const sameType = siteAssets.map((a) => a.assetTag.match(new RegExp(`^(.*-)${code}-(\\d+)$`))).filter(Boolean) as RegExpMatchArray[];
  const anyTag = siteAssets.map((a) => a.assetTag.match(/^(.*-)(?:WC|SS|FS|ST)-\d+$/)).find(Boolean);
  const prefix = sameType[0]?.[1] ?? anyTag?.[1] ?? `${clientCode}-${siteCode}-`;
  const width = sameType[0]?.[2].length ?? 3;
  const n = Math.max(0, ...sameType.map((m) => Number(m[2]))) + 1;
  return `${prefix}${code}-${String(n).padStart(width, '0')}`;
}

/** Adds a unit the inventory sheet did not have (found on site). */
export async function createAsset(input: { buildingId: string; clientId: string; equipmentType: EquipmentType; assetTag: string;
  manufacturer: string; model: string; serialNumber: string; floorId: string | null }): Promise<string> {
  const tag = input.assetTag.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{2,}$/.test(tag)) throw new Error('Check the asset ID: letters, numbers and dashes');
  if (await db.assets.filter((a) => a.assetTag.toUpperCase() === tag).first()) throw new Error(`${tag} already exists`);
  const id = uuid();
  const flags: DataFlag[] = [...(input.serialNumber.trim() ? [] : ['SERIAL_MISSING' as const]), ...(input.manufacturer.trim() ? [] : ['MAKE_UNKNOWN' as const]),
    ...(input.model.trim() ? [] : ['MODEL_UNKNOWN' as const]), 'AGE_UNKNOWN', ...(input.floorId ? [] : ['FLOOR_UNASSIGNED' as const])];
  const asset: Asset = { id, clientId: input.clientId, buildingId: input.buildingId, floorId: input.floorId, locationId: null, equipmentType: input.equipmentType,
    assetTag: tag, serialNumber: input.serialNumber.trim() || null, manufacturer: input.manufacturer.trim() || null, model: input.model.trim() || null,
    candidateMakes: [], installDate: null, installDateEstimated: false, ageRaw: null, status: 'in_service', statusReason: null, dataFlags: flags,
    openDefects: [], lastInspectionId: null, lastInspectionDate: null, lastResult: null, nextDueDate: null, previousMaintenanceDate: null,
    importSource: null, updatedAt: new Date().toISOString() };
  await db.assets.put(asset);
  await enqueue({ type: 'asset.create', entityId: id, payload: { id, buildingId: input.buildingId, equipmentType: input.equipmentType, assetTag: tag,
    manufacturer: asset.manufacturer, model: asset.model, serialNumber: asset.serialNumber, floorId: input.floorId, note: 'Added in the app' } }, true);
  return id;
}

/** Prepares a purchase-order file: photos are shrunk to a sharp, readable JPEG; PDFs are kept as they are. */
export async function prepareDocumentFile(file: File): Promise<{ blob: Blob; name: string; mime: string }> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > DOCUMENT_MAX_BYTES) throw new Error('That PDF is larger than 3 MB. Take a photo of the purchase order instead.');
    return { blob: file, name: file.name || 'purchase-order.pdf', mime: 'application/pdf' };
  }
  if (!file.type.startsWith('image/')) throw new Error('Attach a photo or a PDF of the purchase order.');
  const blob = await compressImage(file, { max: 2200, quality: 0.85, maxBytes: 2_400_000 });
  return { blob, name: (file.name || 'purchase-order').replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg' };
}

/** Adds or changes a site's purchase order. A new file is sent with it; an unchanged one stays on the server. */
export async function saveDocument(d: { id?: string; buildingId: string; clientId: string; number: string; date: string | null; note: string;
  file?: { blob: Blob; name: string; mime: string } | null }, user: User): Promise<SiteDocument> {
  const prev = d.id ? await db.documents.get(d.id) : undefined;
  if (d.file && !DOCUMENT_TYPES.includes(d.file.mime)) throw new Error('Attach a photo or a PDF of the purchase order.');
  const doc = {
    id: d.id ?? uuid(), clientId: d.clientId, buildingId: d.buildingId, kind: 'purchase_order' as const, number: d.number.trim(), date: d.date || null,
    note: d.note.trim(), fileName: d.file ? d.file.name : prev?.fileName ?? null, mime: d.file ? d.file.mime : prev?.mime ?? null,
    size: d.file ? d.file.blob.size : prev?.size ?? null, createdBy: prev?.createdBy ?? user.id, createdByName: prev?.createdByName ?? user.name,
    createdAt: prev?.createdAt ?? new Date().toISOString(),
  };
  // An edit made before the first upload finished must still carry the file (queued edits are merged into one).
  const fileQueued = await db.outbox.where('entityId').equals(doc.id)
    .filter((o) => o.type === 'document.put' && o.state === 'pending' && !!(o.payload as { withFile?: boolean })?.withFile).count();
  await db.documents.put({ ...doc, blob: d.file ? d.file.blob : prev?.blob, synced: false });
  await enqueue({ type: 'document.put', entityId: doc.id, payload: { ...doc, withFile: !!d.file || fileQueued > 0 } }, true);
  return doc;
}

export async function deleteDocument(d: SiteDocument) {
  await db.documents.delete(d.id);
  await enqueue({ type: 'document.put', entityId: d.id, payload: { ...d, deleted: true, withFile: false } }, true);
}

/** The document's file: from this device, or downloaded once and kept for offline use. */
export async function documentBlob(d: SiteDocument): Promise<Blob> {
  const local = await db.documents.get(d.id);
  if (local?.blob) return local.blob;
  const s = getSession();
  const r = await fetch(`/api/documents/${d.id}`, { headers: s ? { Authorization: `Bearer ${s.token}` } : {} }).catch(() => null);
  if (!r?.ok) throw new Error(navigator.onLine ? 'The file could not be opened. It may still be uploading from another phone.' : 'Connect to the internet once to open this file.');
  const blob = await r.blob();
  if (local) await db.documents.update(d.id, { blob });
  return blob;
}
