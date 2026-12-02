import type {
  Asset, AssetStatus, CheckEntry, FunctionalTest, Inspection, InspectionHeader, InspectionResult, OpenDefect,
} from './types.ts';
import type { ChecklistTemplate } from './templates.ts';
import { isISODate } from './dates.ts';
import { nextQuarterDue } from './quarters.ts';

export interface Issue {
  path: string; // e.g. "checks.3.remark", "functionalTest.result"
  message: string;
  severity: 'error' | 'warning';
}

export function emptyFunctionalTest(): FunctionalTest {
  return {
    required: null, reference: '', method: '', criteria: '', observations: '',
    result: null, specifiedLoadKg: null, actualLoadKg: null,
  };
}

export function emptyChecks(t: ChecklistTemplate): CheckEntry[] {
  return t.checks.map((c) => ({ no: c.no, status: null, remark: '', measurement: null, photoIds: [] }));
}

export interface DerivedResult {
  allPassed: boolean;
  defectsIdentified: boolean;
  retestAuto: boolean;
  failedChecks: number[];
  rectifiedChecks: number[];
  maintenanceChecks: number[];
  safetyCriticalFails: number[];
  testFailed: boolean;
  outOfService: boolean;
  complete: boolean;
}

/** Applies the paper form's logic to the current entries. Pure and deterministic. */
export function deriveResult(t: ChecklistTemplate, checks: CheckEntry[], ft: FunctionalTest): DerivedResult {
  const byNo = new Map(checks.map((c) => [c.no, c]));
  const failed: number[] = [];
  const rect: number[] = [];
  const maint: number[] = [];
  const critical: number[] = [];
  let complete = true;
  for (const item of t.checks) {
    const e = byNo.get(item.no);
    if (!e?.status) { complete = false; continue; }
    if (e.status === 'F') {
      failed.push(item.no);
      if (item.safetyCritical) critical.push(item.no);
    }
    if (e.status === 'RECT') rect.push(item.no);
    if (e.status === 'M') maint.push(item.no);
  }
  // The functional test is no longer asked (Nov 2026). Inspections from before that recorded a failed test keep it.
  const testFailed = ft.required === 'yes' && ft.result === 'fail';
  const defects = failed.length > 0 || rect.length > 0 || testFailed;
  return {
    allPassed: complete && !defects,
    defectsIdentified: defects,
    retestAuto: failed.length > 0 || testFailed,
    failedChecks: failed,
    rectifiedChecks: rect,
    maintenanceChecks: maint,
    safetyCriticalFails: critical,
    testFailed,
    // A failed load test is treated like a safety-critical failure: the unit cannot be trusted with a patient.
    outOfService: critical.length > 0 || testFailed,
    complete,
  };
}

/** What the checks suggest: Fail when anything is not OK (any check marked Problem), otherwise Pass. The inspector decides. */
export function suggestedOverall(d: Pick<DerivedResult, 'failedChecks' | 'testFailed'>): 'pass' | 'fail' {
  return d.failedChecks.length > 0 || d.testFailed ? 'fail' : 'pass';
}

/** Plain fixes for the usual failures, picked from the failed checks' words. */
const FIXES: [RegExp, string][] = [
  [/punctur|no air|tyre|tire|pressure/i, 'Fill air in the tyres or repair the tyre'],
  [/castor|axle|bearing|\bwheels?\b(?! locks?)/i, 'Repair or replace the wheel'],
  [/brake|wheel locks?|braking|stop/i, 'Fix the brakes'],
  [/footrest|armrest|leg support/i, 'Replace the armrests / footrests'],
  [/belt|strap|restraint|harness/i, 'Replace the straps / safety belt'],
  [/fabric|cushion|seat|backrest|stitch|canvas/i, 'Replace the seat / fabric'],
  [/hinge|pivot|latch|catch|pin|fold|spreader|joining|release/i, 'Repair the locks and hinges'],
  [/frame|crack|bent|weld|rust|corros|broken|break/i, 'Repair or replace the frame'],
  [/anti-?tipper|stabil|shaky|unstable/i, 'Fix the stability (anti-tipper / frame)'],
  [/grease|oil|lubric/i, 'Oil and grease the moving parts'],
];

/**
 * What has to be fixed on a failed unit, in short plain words, ending with "then re-inspect"
 * (e.g. "Fill air in the tyres or repair the tyre; Fix the brakes, then re-inspect").
 * Order: the inspector's own words; short fixes picked from the remarks; a written "Corrective action:"; fixes from the check names.
 */
export function correctiveAction(t: ChecklistTemplate, insp: Pick<Inspection, 'checks' | 'result'>): string {
  const done = (s: string) => `${s.replace(/[.,\s]+$/, '')}, then re-inspect`;
  const own = insp.result.correctiveAction?.trim();
  if (own) return done(own);
  const failed = insp.checks.filter((c) => c.status === 'F');
  const pick = (text: string) => {
    let fixes = FIXES.filter(([re]) => re.test(text)).map(([, fix]) => fix);
    if (fixes.includes(FIXES[0][1])) fixes = fixes.filter((f) => f !== FIXES[1][1]); // the tyre fix already covers the wheel
    return fixes.slice(0, 3);
  };
  const fromWords = pick([...failed.map((c) => c.remark), insp.result.overallReason ?? ''].join(' | '));
  if (fromWords.length) return done(fromWords.join('; '));
  const written = failed.map((c) => c.remark.match(/corrective action:\s*(.+)$/i)?.[1]).find(Boolean);
  if (written) return done(written.replace(/\s*(and\s+)?re-?test\.?$/i, ''));
  const fromChecks = pick(failed.map((c) => t.checks.find((i) => i.no === c.no)?.label ?? '').join(' | '));
  if (fromChecks.length) return done(fromChecks.join('; '));
  const why = (insp.result.overallReason || failed[0]?.remark || '').trim();
  return done(why ? `Repair: ${why}` : 'Repair the unit');
}

/** True when an inspection recorded the old Functional / Load Test (it is printed only for those). */
export function hasFunctionalTest(ft: FunctionalTest): boolean {
  return ft.required === 'yes' || ft.required === 'no';
}

/** Not fit for use: the inspector's call when made, otherwise the suggestion. */
export function isUnfit(d: Pick<DerivedResult, 'outOfService'>, result: Pick<InspectionResult, 'overall'>): boolean {
  return result.overall ? result.overall === 'fail' : d.outOfService;
}

/** Recomputes the result block, keeping the inspector's manual inputs. */
export function applyDerivedResult(t: ChecklistTemplate, insp: Pick<Inspection, 'checks' | 'functionalTest' | 'result'>): InspectionResult {
  const d = deriveResult(t, insp.checks, insp.functionalTest);
  return {
    ...insp.result,
    allPassed: d.allPassed,
    defectsIdentified: d.defectsIdentified,
    // With a final result, only a Fail needs a re-test (Pass = fit for use); older inspections keep the checks' rule.
    retestRequired: insp.result.overall ? insp.result.overall === 'fail' : d.retestAuto || insp.result.retestManual,
  };
}

export function functionalTestBlockers(checks: CheckEntry[]): number[] {
  return checks.filter((c) => c.status === 'F').map((c) => c.no);
}

export type TestGate = 'locked' | 'blocked' | 'open';

/**
 * The Functional / Load Test record follows the checklist:
 *  - locked:  some check is still unanswered, so the test cannot be recorded yet
 *  - blocked: a check is Fail, so the test is not performed (the unit already fails)
 *  - open:    every check is answered and none is Fail (P, M, NA or RECT), so the test Pass / Fail applies
 */
export function functionalTestGate(t: ChecklistTemplate, checks: CheckEntry[]): { gate: TestGate; failed: number[] } {
  const failed = functionalTestBlockers(checks);
  if (failed.length) return { gate: 'blocked', failed };
  const allAnswered = t.checks.every((i) => checks.find((c) => c.no === i.no)?.status);
  return { gate: allAnswered ? 'open' : 'locked', failed };
}

/**
 * Keeps the test record consistent with the gate. When a check is Fail the test is "not performed" (recorded as
 * Not applicable, with no Yes/No answer). When "Test required" is No the remaining test fields do not apply.
 */
export function normalizeFunctionalTest(ft: FunctionalTest, checks: CheckEntry[], t: ChecklistTemplate): FunctionalTest {
  const { gate } = functionalTestGate(t, checks);
  if (gate === 'blocked') return { ...ft, required: null, result: 'na', specifiedLoadKg: null, actualLoadKg: null };
  if (gate === 'open' && ft.required === null && ft.result === 'na') return { ...ft, result: null }; // the check that failed was corrected
  if (ft.required === 'no') return { ...ft, result: 'na', specifiedLoadKg: null, actualLoadKg: null };
  if (ft.required === 'yes' && ft.result === 'na') return { ...ft, result: null };
  return ft;
}

export function validateInspection(t: ChecklistTemplate, insp: Inspection, forSubmit = true): Issue[] {
  const issues: Issue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message, severity: 'error' });
  const h = insp.header;

  if (forSubmit) {
    const required: (keyof InspectionHeader)[] = ['customerSite', 'equipmentAssetId', 'inspectionDate', 'technician',
      'customerOrganization', 'siteLocationDepartment', 'nextDueDate', 'inspectionPerformedBy'];
    for (const k of required) if (!String(h[k] ?? '').trim()) err(`header.${k}`, 'Required');
    if (h.inspectionDate && !isISODate(h.inspectionDate)) err('header.inspectionDate', 'Invalid date');
    if (h.nextDueDate && h.inspectionDate && h.nextDueDate < h.inspectionDate) err('header.nextDueDate', 'Must be after the inspection date');
  }

  const quick = insp.result.quickFail === true;
  for (const item of quick ? [] : t.checks) {
    const e = insp.checks.find((c) => c.no === item.no);
    const p = `checks.${item.no}`;
    if (!e?.status) { if (forSubmit) err(`${p}.status`, 'Select P / F / NA / RECT'); continue; }
    if (e.status === 'NA' && !item.allowNA) err(`${p}.status`, 'NA is not permitted for this check');
    if ((e.status === 'F' || e.status === 'RECT' || e.status === 'M') && !e.remark.trim())
      err(`${p}.remark`, e.status === 'F' ? 'A remark is required for a Fail' : e.status === 'M' ? 'Describe the maintenance needed' : 'Describe what was rectified');
    if (item.measurement) {
      const m = item.measurement;
      if (e.measurement == null) {
        if (m.requirement === 'always' && e.status !== 'NA') err(`${p}.measurement`, `${m.label} is required`);
      } else if ((m.min != null && e.measurement < m.min) || (m.max != null && e.measurement > m.max)) {
        issues.push({ path: `${p}.measurement`, message: `Outside expected range ${m.min ?? ''}–${m.max ?? ''} ${m.unit}`, severity: 'warning' });
      }
    }
    if (e.status === 'F' && e.photoIds.length === 0)
      issues.push({ path: `${p}.photo`, message: 'Add a photo of the defect as evidence', severity: 'warning' });
  }

  const d = deriveResult(t, insp.checks, insp.functionalTest);
  if ((d.failedChecks.length > 0 || d.testFailed) && !insp.result.correctiveActionRef.trim())
    err('result.correctiveActionRef', 'A corrective action reference is required when a defect fails');
  if (insp.kind === 'retest' && !insp.retestOf) err('retestOf', 'Re-test must reference the failed inspection');
  if (quick) {
    if (insp.result.overall !== 'fail') err('result.overall', 'A quick check can only mark the unit not fit for use');
    if (!insp.result.overallReason?.trim()) err('result.overallReason', 'Write what is wrong');
  }
  // The inspector always chooses Pass or Fail. The app only suggests; a reason for going the other way is optional.
  if (!quick && forSubmit && !insp.result.overall) err('result.overall', 'Choose the final result: Pass or Fail');

  if (forSubmit && !insp.technicianSignature) err('technicianSignature', 'Technician signature required');
  return issues;
}

export const blocking = (issues: Issue[]) => issues.filter((i) => i.severity === 'error');

/** Details the certificate prints that this unit's record still lacks, in plain words. */
export function missingDetails(a: Pick<Asset, 'manufacturer' | 'model' | 'serialNumber' | 'floorId' | 'installDate'>): string[] {
  const out: string[] = [];
  if (!a.manufacturer) out.push('make');
  if (!a.model) out.push('model');
  if (!a.serialNumber) out.push('serial no.');
  if (!a.floorId) out.push('floor');
  if (!a.installDate) out.push('purchase date');
  return out;
}

/**
 * Inspections are quarterly (financial-year quarters): a unit inspected any day in Q3 is next due in Q4,
 * by Q4's last day. The template's intervalDays is kept for reference only.
 */
export function nextDueFrom(inspectionDate: string, _t?: ChecklistTemplate): string {
  return nextQuarterDue(inspectionDate);
}

/**
 * The asset's state after an inspection is submitted. The inspector's final result decides (Nov 2026):
 *  • Fail → out of service (red) until an inspection passes
 *  • Pass → in service (green); problems noted in the checks stay on the inspection record
 * Inspections without a final result (older ones) keep the earlier rules: safety-critical Fail → out of service,
 * other Fail → re-test required.
 */
export function assetAfterInspection(t: ChecklistTemplate, asset: Asset, insp: Inspection): Pick<Asset,
  'status' | 'statusReason' | 'openDefects' | 'lastInspectionId' | 'lastInspectionDate' | 'lastResult' | 'nextDueDate' | 'previousMaintenanceDate'> {
  const d = deriveResult(t, insp.checks, insp.functionalTest);
  const defects: OpenDefect[] = [];
  const raisedAt = insp.header.inspectionDate;
  for (const no of d.failedChecks) {
    const item = t.checks.find((c) => c.no === no)!;
    const e = insp.checks.find((c) => c.no === no)!;
    defects.push({ inspectionId: insp.id, checkNo: no, label: item.label, remark: e.remark, safetyCritical: item.safetyCritical,
      correctiveActionRef: insp.result.correctiveActionRef, raisedAt });
  }
  if (d.testFailed) {
    defects.push({ inspectionId: insp.id, checkNo: 'TEST', label: 'Functional / load test', remark: insp.functionalTest.observations,
      safetyCritical: true, correctiveActionRef: insp.result.correctiveActionRef, raisedAt });
  }
  let status: AssetStatus = 'in_service';
  let reason: string | null = null;
  const unfit = isUnfit(d, insp.result);
  const why = insp.result.overallReason?.trim();
  if (insp.result.overall) {
    if (unfit) {
      status = 'out_of_service';
      reason = `Fix: ${correctiveAction(t, insp)}`;
    }
    return {
      status, statusReason: reason, openDefects: unfit ? defects : [], lastInspectionId: insp.id, lastInspectionDate: insp.header.inspectionDate,
      lastResult: unfit ? 'fail' : 'pass',
      nextDueDate: insp.header.nextDueDate || nextDueFrom(insp.header.inspectionDate, t),
      previousMaintenanceDate: asset.lastInspectionDate ?? asset.previousMaintenanceDate,
    };
  }
  if (unfit && d.outOfService) {
    status = 'out_of_service';
    const items = d.safetyCriticalFails.map((n) => `#${n}`).concat(d.testFailed ? ['load test'] : []);
    reason = `Safety-critical failure (${items.join(', ')}) — out of service until a re-test passes`;
  } else if (unfit) {
    status = 'out_of_service';
    reason = `Marked not fit for use by the inspector${why ? `: ${why}` : ''}`;
  } else if (insp.result.retestRequired) {
    status = 'retest_required';
    reason = d.failedChecks.length ? `Failed check ${d.failedChecks.map((n) => `#${n}`).join(', ')} — re-test required` : 'Re-test requested by inspector';
  }
  return {
    status,
    statusReason: reason,
    openDefects: defects,
    lastInspectionId: insp.id,
    lastInspectionDate: insp.header.inspectionDate,
    lastResult: unfit ? 'fail' : d.defectsIdentified ? 'defects' : 'pass',
    nextDueDate: insp.header.nextDueDate || nextDueFrom(insp.header.inspectionDate, t),
    previousMaintenanceDate: asset.lastInspectionDate ?? asset.previousMaintenanceDate,
  };
}

/**
 * Whether a second person must approve an inspection before it is final.
 * Think Healthcare decided (Nov 2026) that the inspector's signature is enough: signing makes
 * the inspection final and the certificate ready. Inspections already waiting for approval can
 * still be approved. Set to true to bring the review step back.
 */
export const REVIEW_REQUIRED = false;

/**
 * Everyone shares one account, so "mine" means the inspection carries my name as technician.
 * (Drafts from before a name was set fall back to the account.)
 */
export function isMine(insp: Inspection, user: { id: string; name: string }): boolean {
  const t = insp.header.technician?.trim();
  // Two inspectors on one visit (2 Dec 2026): "Shikha, Ashish Dalal" is mine for either of them.
  return t ? t.split(/\s*,\s*/).includes(user.name) : insp.createdBy === user.id;
}

export const isOpen = (insp: Inspection) => insp.status === 'draft' || insp.status === 'returned';

export function canEdit(insp: Inspection, role: string, userId: string): boolean {
  if (insp.status === 'finalized' || insp.status === 'discarded') return false;
  if (insp.status === 'submitted') return false;
  if (role === 'client_admin') return false;
  if (role === 'inspector') return insp.createdBy === userId;
  return role === 'admin' || role === 'reviewer';
}
