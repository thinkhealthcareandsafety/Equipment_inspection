// Core domain types shared by the API server and the offline-first client.

export type EquipmentType = 'wheelchair' | 'scoop_stretcher' | 'folding_stretcher';

export const EQUIPMENT_LABELS: Record<EquipmentType, string> = {
  wheelchair: 'Wheelchair',
  scoop_stretcher: 'Scoop Stretcher',
  folding_stretcher: 'Foldable Stretcher',
};

export const EQUIPMENT_CODES: Record<EquipmentType, string> = {
  wheelchair: 'WC',
  scoop_stretcher: 'SS',
  folding_stretcher: 'FS',
};

export type Role = 'admin' | 'inspector' | 'reviewer' | 'client_admin';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  inspector: 'Inspector',
  reviewer: 'Reviewer',
  client_admin: 'Client Admin',
};

/**
 * P / F / NA / RECT as printed on the paper form, plus M (Maintenance) which
 * inspectors already hand-write on the sheet ("P/F/M"). M = usable, but needs
 * servicing; it does not block a Pass.
 */
export type CheckStatus = 'P' | 'F' | 'M' | 'NA' | 'RECT';

export const CHECK_STATUSES: CheckStatus[] = ['P', 'F', 'M', 'NA', 'RECT'];

export const STATUS_LABELS: Record<CheckStatus, string> = {
  P: 'Pass',
  F: 'Fail',
  M: 'Maintenance',
  NA: 'Not applicable',
  RECT: 'Rectified',
};

/** not_on_site: the unit was not at the site (moved / missing); it stays listed and reported, but is not due. */
export type AssetStatus = 'in_service' | 'out_of_service' | 'retest_required' | 'removed' | 'not_on_site';

export type DataFlag =
  | 'MAKE_UNKNOWN'
  | 'MAKE_AMBIGUOUS'
  | 'MODEL_UNKNOWN'
  | 'AGE_UNKNOWN'
  | 'AGE_ESTIMATED'
  | 'AGE_AMBIGUOUS'
  | 'SERIAL_MISSING'
  | 'FLOOR_UNASSIGNED'
  | 'TYPE_INFERRED'
  | 'QTY_RECONCILED'
  | 'TAKEN_FOR_REPLACEMENT';

export const DATA_FLAG_LABELS: Record<DataFlag, string> = {
  MAKE_UNKNOWN: 'Make not recorded',
  MAKE_AMBIGUOUS: 'Make is one of several listed',
  MODEL_UNKNOWN: 'Model not recorded',
  AGE_UNKNOWN: 'Age / purchase date not recorded',
  AGE_ESTIMATED: 'Purchase date estimated from age',
  AGE_AMBIGUOUS: 'Age range shared across units',
  SERIAL_MISSING: 'No manufacturer serial number',
  FLOOR_UNASSIGNED: 'Floor / location not yet assigned',
  TYPE_INFERRED: 'Equipment type inferred from description',
  QTY_RECONCILED: 'Quantity split was reconciled by the importer',
  TAKEN_FOR_REPLACEMENT: 'Inventory says "taken for replacement"',
};

export interface Client { id: string; name: string; code: string; seq?: number }

/** The client's person to call at a site (facility manager, coordinator, security desk). */
export interface SiteContact {
  id: string;
  name: string;
  phone: string;
  role: string;
  email?: string;
}

export interface Building {
  id: string; clientId: string; name: string; city: string; code: string;
  address?: string | null; notes?: string | null;
  /** Missing on rows downloaded before contacts existed; treat as []. */
  contacts?: SiteContact[];
  /** Map pin / address search for the site page and directions. */
  geo?: import('./geo.ts').SiteGeo | null;
  /** Where the units are kept, one place per line, e.g. "Level 1 – outside Medical Room". */
  placement?: string | null;
  /** Closed for now: hidden from daily lists, schedule and reports; nothing is deleted (Reopen on the site page). */
  closed?: boolean;
  seq?: number;
}

/** A paper that belongs to a site, for now the client's purchase order: its number, date, and a photo or PDF. */
export interface SiteDocument {
  id: string;
  clientId: string;
  buildingId: string;
  kind: 'purchase_order';
  number: string;
  date: string | null; // YYYY-MM-DD
  note: string;
  fileName: string | null;
  mime: string | null; // null when only the number was recorded
  size: number | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  deleted?: boolean;
  seq?: number;
}

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** Kept under the host's 4.5 MB request limit once base64-encoded. */
export const DOCUMENT_MAX_BYTES = 3_000_000;

/** A planned visit to a site to inspect its units. "Done" is derived from the units, not stored. */
export interface Visit {
  id: string;
  clientId: string;
  buildingId: string;
  date: string; // YYYY-MM-DD
  /** Start time 'HH:MM' (India time); '' on visits planned before times existed (treated as 10:00). */
  time?: string;
  inspector: string; // team member's name, '' when not decided yet
  note: string;
  status: 'planned' | 'cancelled';
  createdBy: string;
  createdByName: string;
  updatedAt: string;
  seq?: number;
}

export interface Floor {
  id: string; buildingId: string; clientId: string; name: string; sortOrder: number;
  /** Building / tower / wing within the site, e.g. "A" or "Tower 2"; empty when the site has one building. */
  block?: string | null;
  seq?: number;
}

export interface Location { id: string; floorId: string; buildingId: string; clientId: string; name: string; seq?: number }

export interface OpenDefect {
  inspectionId: string;
  checkNo: number | 'TEST';
  label: string;
  remark: string;
  safetyCritical: boolean;
  correctiveActionRef: string;
  raisedAt: string;
}

export interface Asset {
  id: string;
  clientId: string;
  buildingId: string;
  floorId: string | null;
  locationId: string | null;
  equipmentType: EquipmentType;
  assetTag: string;
  serialNumber: string | null;
  manufacturer: string | null;
  model: string | null;
  candidateMakes: string[];
  installDate: string | null; // YYYY-MM-DD
  installDateEstimated: boolean;
  ageRaw: string | null;
  status: AssetStatus;
  statusReason: string | null;
  dataFlags: DataFlag[];
  openDefects: OpenDefect[];
  lastInspectionId: string | null;
  lastInspectionDate: string | null;
  lastResult: 'pass' | 'defects' | 'fail' | null;
  nextDueDate: string | null;
  previousMaintenanceDate: string | null;
  importSource: { sheet: string; row: number; raw: Record<string, string> } | null;
  updatedAt: string;
  seq?: number;
}

export interface Signature {
  name: string;
  userId: string;
  dataUrl: string; // PNG data URL
  signedAt: string; // ISO timestamp
}

export interface CheckEntry {
  no: number;
  status: CheckStatus | null;
  remark: string;
  measurement: number | null;
  photoIds: string[];
}

export interface FunctionalTest {
  required: 'yes' | 'no' | null;
  reference: string;
  method: string;
  criteria: string;
  observations: string;
  result: 'pass' | 'fail' | 'na' | null;
  specifiedLoadKg: number | null;
  actualLoadKg: number | null;
}

export interface InspectionResult {
  allPassed: boolean;
  defectsIdentified: boolean;
  retestRequired: boolean;
  retestManual: boolean; // inspector ticked it in addition to auto-derived
  correctiveActionRef: string;
  /**
   * The inspector's final call. The checks only suggest it (a failed safety-critical check or load test
   * suggests Fail). Missing on inspections made before Nov 2026: the suggestion stands.
   */
  overall?: 'pass' | 'fail' | null;
  /** Required when the inspector's call differs from the suggestion. */
  overallReason?: string;
  /**
   * Quick "Not fit for use": the inspector stopped without going through every check (short on time,
   * the defect is obvious). overall is 'fail' and overallReason says what is wrong.
   */
  quickFail?: boolean;
  /** On a Fail: what has to be fixed before the unit is re-inspected (e.g. "Fill air in the tyres"). */
  correctiveAction?: string;
}

/** Header fields — keys mirror the paper form rows, in order. */
export interface InspectionHeader {
  customerSite: string;
  equipmentAssetId: string;
  inspectionDate: string;
  technician: string;
  customerOrganization: string;
  siteLocationDepartment: string;
  equipmentType: EquipmentType;
  manufacturer: string;
  model: string;
  serialNumber: string;
  installDate: string;
  previousMaintenanceDate: string;
  nextDueDate: string;
  inspectionPerformedBy: string;
  /** General notes from the inspector (optional), printed on the certificate. */
  notes?: string;
}

/** 'discarded': an unfinished inspection someone threw away. Kept on the server (soft delete) so every device hides it. */
export type InspectionStatus = 'draft' | 'submitted' | 'returned' | 'finalized' | 'discarded';

export interface InspectionEvent {
  at: string;
  by: string;
  byName: string;
  action: string; // e.g. "check.status", "header.model", "submit"
  field?: string;
  from?: unknown;
  to?: unknown;
  offline?: boolean;
}

export interface Inspection {
  id: string;
  clientId: string;
  buildingId: string;
  assetId: string;
  templateId: EquipmentType;
  templateVersion: number;
  kind: 'routine' | 'retest';
  retestOf: string | null;
  status: InspectionStatus;
  header: InspectionHeader;
  checks: CheckEntry[];
  functionalTest: FunctionalTest;
  result: InspectionResult;
  technicianSignature: Signature | null;
  reviewerSignature: Signature | null;
  reviewerComment: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
  events: InspectionEvent[];
  /** Voice notes recorded on this inspection (audio stored like photos, by id). */
  voiceNotes?: { id: string; seconds: number; at: string; by: string }[];
  seq?: number;
}

export interface PhotoMeta {
  id: string;
  inspectionId: string;
  checkNo: number | null;
  mime: string;
  caption: string;
  createdAt: string;
  createdBy: string;
}

export interface TeamMember {
  id: string;
  name: string;
  designation: string; // Inspector / Senior Inspector / Trainer / Reviewer
  phone: string | null;
  email: string | null;
  active: boolean;
  seq?: number;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  clientId: string | null;
  teamMemberId: string | null;
}
