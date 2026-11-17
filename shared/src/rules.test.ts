import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, assetAfterInspection, blocking, dayLabel, daysLeftIn, DEFAULT_TEMPLATES, deriveResult, emptyChecks, emptyFunctionalTest,
  fyLabel, lockMessage, needsInspection, nextDueFrom, pastQuarters, quarterFromKey, quarterLabel, quarterLock, quarterOf,
  shiftQuarter, suggestedOverall, correctiveAction, unitQuarterState, validateInspection, type Asset, type CheckStatus, type Inspection,
} from './index.ts';

const t = DEFAULT_TEMPLATES.wheelchair;
const sig = { name: 'Ashish Dalal', userId: 'u1', dataUrl: 'data:image/png;base64,', signedAt: '2026-10-30T10:00:00Z' };

function make(statuses: Partial<Record<number, CheckStatus>>, remarks: Record<number, string> = {}): Inspection {
  return {
    id: 'i1', clientId: 'c', buildingId: 'b', assetId: 'a', templateId: 'wheelchair', templateVersion: 1, kind: 'routine', retestOf: null,
    status: 'draft',
    header: { customerSite: 'NKP Mumbai', equipmentAssetId: 'JLL-NKP-WC-001', inspectionDate: '2026-10-30', technician: 'Ashish Dalal',
      customerOrganization: 'JLL', siteLocationDepartment: '10th Floor', equipmentType: 'wheelchair', manufacturer: '', model: '', serialNumber: '',
      installDate: '', previousMaintenanceDate: '', nextDueDate: addDays('2026-10-30', 90), inspectionPerformedBy: 'Ashish Dalal' },
    checks: emptyChecks(t).map((c) => ({ ...c, status: statuses[c.no] ?? 'P', remark: remarks[c.no] ?? '' })),
    functionalTest: { ...emptyFunctionalTest(), required: 'no', result: 'na' },
    result: { allPassed: false, defectsIdentified: false, retestRequired: false, retestManual: false, correctiveActionRef: '' },
    technicianSignature: sig, reviewerSignature: null, reviewerComment: '', createdBy: 'u1', createdAt: '', updatedAt: '', rev: 0, events: [],
  };
}

test('quarters follow the Indian financial year (Q3 = Oct-Dec)', () => {
  const q = quarterOf('2026-11-04');
  assert.deepEqual([q.key, q.n, q.from, q.to], ['2026-Q3', 3, '2026-10-01', '2026-12-31']);
  assert.equal(quarterLabel(q), 'Q3 · Oct–Dec 2026');
  assert.equal(fyLabel(q), 'FY 2026-27');
  const q4 = shiftQuarter(q, 1);
  assert.deepEqual([q4.key, q4.from, q4.to], ['2026-Q4', '2027-01-01', '2027-03-31']);
  assert.deepEqual([quarterOf('2027-03-31').key, quarterOf('2027-04-01').key], ['2026-Q4', '2027-Q1']);
  assert.equal(shiftQuarter(quarterOf('2026-04-10'), -1).key, '2025-Q4');
  assert.equal(quarterFromKey('2026-Q2')!.from, '2026-07-01');
  assert.equal(daysLeftIn(q, '2026-12-31'), 1);
});

test('quarterly: next due is the last day of the next quarter for every checklist', () => {
  for (const tpl of Object.values(DEFAULT_TEMPLATES)) assert.equal(nextDueFrom('2026-11-04', tpl), '2027-03-31');
  assert.equal(nextDueFrom('2026-12-31'), '2027-03-31');
  assert.equal(nextDueFrom('2027-01-01'), '2027-06-30');
});

test('one inspection per unit per quarter; failed units can always be re-tested', () => {
  const done = { lastInspectionDate: '2026-11-04', status: 'in_service' as const };
  const lock = quarterLock(done, '2026-11-20')!;
  assert.equal(lock.opens.from, '2027-01-01');
  assert.match(lockMessage('JLL-BB-WC-001', lock), /done for Q3 .* Q4 inspection opens on 01 Jan 2027/);
  assert.equal(quarterLock(done, '2027-01-01'), null, 'Q4 opens on 1 Jan');
  assert.equal(quarterLock({ ...done, status: 'out_of_service' }, '2026-11-20'), null);
  assert.equal(quarterLock({ ...done, status: 'retest_required' }, '2026-11-20'), null);
  assert.equal(quarterLock({ lastInspectionDate: '2026-09-30', status: 'in_service' }, '2026-11-20'), null, 'done in Q2 is due in Q3');
  assert.equal(quarterLock({ lastInspectionDate: null, status: 'in_service' }, '2026-11-20'), null);
  assert.equal(unitQuarterState(done, '2026-11-20'), 'done');
  assert.equal(unitQuarterState({ lastInspectionDate: null }, '2026-11-20'), 'todo');
  assert.equal(unitQuarterState({ lastInspectionDate: null }, '2026-12-20'), 'closing');
  assert.equal(needsInspection({ lastInspectionDate: null, status: 'removed' }, '2026-11-20'), false);
});

test('past quarters run from the first inspection to last quarter, newest first', () => {
  assert.deepEqual(pastQuarters('2026-11-04', '2026-11-20').map((q) => q.key), []);
  assert.deepEqual(pastQuarters('2026-11-04', '2027-01-02').map((q) => q.key), ['2026-Q3']);
  assert.deepEqual(pastQuarters('2026-05-01', '2027-01-02').map((q) => q.key), ['2026-Q3', '2026-Q2', '2026-Q1']);
  assert.equal(dayLabel('2026-11-12', '2026-11-04'), 'Thu 12 Nov');
  assert.equal(dayLabel('2026-11-05', '2026-11-04'), 'Tomorrow');
});

test('Fail and Maintenance and Rectified need a remark', () => {
  for (const s of ['F', 'M', 'RECT'] as CheckStatus[]) {
    const errs = blocking(validateInspection(t, make({ 4: s }), true));
    assert.ok(errs.some((e) => e.path === 'checks.4.remark'), `remark required for ${s}`);
  }
});

test('no functional test any more: an inspection is complete when every check is answered', () => {
  const insp = make({});
  insp.functionalTest = emptyFunctionalTest(); // never asked
  insp.result = { ...insp.result, overall: 'pass' };
  assert.equal(deriveResult(t, insp.checks, insp.functionalTest).complete, true);
  assert.deepEqual(blocking(validateInspection(t, insp)), []);
  insp.checks[4].status = null;
  assert.deepEqual(blocking(validateInspection(t, insp)).map((e) => e.path), ['checks.5.status']);
});

test('an old inspection that recorded a failed load test still counts it', () => {
  const insp = make({});
  insp.functionalTest = { ...insp.functionalTest, required: 'yes', result: 'fail', observations: 'Slipped on ramp' };
  assert.equal(deriveResult(t, insp.checks, insp.functionalTest).testFailed, true);
});

test('a problem on a safety-critical check needs a CAR (filled in by the app)', () => {
  const insp = make({ 3: 'F' }, { 3: 'Puncture' });
  insp.result = { ...insp.result, overall: 'fail' };
  assert.ok(blocking(validateInspection(t, insp)).some((e) => e.path === 'result.correctiveActionRef'));
  insp.result.correctiveActionRef = 'CAR-NKP-0001';
  assert.deepEqual(blocking(validateInspection(t, insp)), []);
  const after = assetAfterInspection(t, { lastInspectionDate: null, previousMaintenanceDate: null } as Asset, insp);
  assert.equal(after.status, 'out_of_service');
  assert.equal(after.openDefects.length, 1);
  assert.equal(after.nextDueDate, '2027-01-28');
});

test('NA is rejected where the form does not allow it', () => {
  assert.ok(blocking(validateInspection(t, make({ 3: 'NA' }))).some((e) => e.path === 'checks.3.status'));
});

test('final result: any problem suggests Fail; the inspector decides; only Pass (green) or Fail (red)', () => {
  const blank = { lastInspectionDate: null, previousMaintenanceDate: null } as Asset;
  const errs = (i: Inspection) => blocking(validateInspection(t, i)).map((e) => e.path);
  const suggest = (i: Inspection) => suggestedOverall(deriveResult(t, i.checks, i.functionalTest));

  // Always asked.
  const ok = make({});
  ok.result = { ...ok.result, overall: null, overallReason: '' };
  assert.ok(errs(ok).includes('result.overall'));
  assert.equal(suggest(ok), 'pass');
  ok.result.overall = 'pass';
  assert.deepEqual(errs(ok), []);
  const a0 = assetAfterInspection(t, blank, ok);
  assert.deepEqual([a0.status, a0.lastResult], ['in_service', 'pass']);

  // Any problem (even a non-safety one) suggests Fail.
  const minor = make({ 4: 'F' }, { 4: 'Grip loose' });
  minor.result = { ...minor.result, correctiveActionRef: 'CAR-2', retestRequired: true, overall: null };
  assert.equal(suggest(minor), 'fail');
  // Maintenance only is still a Pass.
  assert.equal(suggest(make({ 4: 'M' }, { 4: 'Oil wheels' })), 'pass');

  // The inspector passes it anyway: no reason needed, unit is green (never yellow), no open problems.
  minor.result.overall = 'pass';
  assert.deepEqual(errs(minor), []);
  const a1 = assetAfterInspection(t, blank, minor);
  assert.deepEqual([a1.status, a1.lastResult, a1.openDefects.length], ['in_service', 'pass', 0]);

  // Fail: red, with the failed checks and the reason.
  const fail = make({ 3: 'F' }, { 3: 'Brake cover missing' });
  fail.result = { ...fail.result, overall: 'fail', overallReason: 'Brake slips', correctiveActionRef: 'CAR-3' };
  assert.deepEqual(errs(fail), []);
  const a2 = assetAfterInspection(t, blank, fail);
  assert.deepEqual([a2.status, a2.lastResult], ['out_of_service', 'fail']);
  assert.match(a2.statusReason ?? '', /^Fix: Fix the brakes, then re-inspect$/);

  // All fine but the inspector fails it: allowed, reason optional.
  const odd = make({});
  odd.result = { ...odd.result, overall: 'fail', overallReason: '' };
  assert.deepEqual(errs(odd), []);
  assert.equal(assetAfterInspection(t, blank, odd).status, 'out_of_service');

  // Inspections signed before this change (no final result) keep their earlier outcome.
  const old = make({ 4: 'F' }, { 4: 'Grip loose' });
  old.result = { ...old.result, correctiveActionRef: 'CAR-5', retestRequired: true };
  assert.equal(assetAfterInspection(t, blank, old).status, 'retest_required');
});

test('corrective action: the inspector\'s words, else short plain fixes, else a written corrective action', () => {
  const insp = make({ 2: 'F', 3: 'F' }, { 2: 'Low tyre pressure', 3: 'Brakes weak' });
  assert.equal(correctiveAction(t, insp), 'Fill air in the tyres or repair the tyre; Fix the brakes, then re-inspect');
  insp.result = { ...insp.result, correctiveAction: 'Fill air in the tyre' };
  assert.equal(correctiveAction(t, insp), 'Fill air in the tyre, then re-inspect');
  // Words we do not recognise: a "Corrective action:" written in a remark is used.
  const odd = make({ 6: 'F' }, { 6: 'Odd noise. Corrective action: Replace the motor and retest.' });
  assert.equal(correctiveAction(t, odd), 'Replace the motor, then re-inspect');
});

test('quick Not fit for use: no checks needed, only what is wrong; the unit goes out of service', () => {
  const blank = { lastInspectionDate: null, previousMaintenanceDate: null } as Asset;
  const q = make({});
  q.checks = q.checks.map((c) => ({ ...c, status: null }));
  q.functionalTest = emptyFunctionalTest();
  q.result = { ...q.result, quickFail: true, overall: 'fail', overallReason: '' };
  const errs = () => blocking(validateInspection(t, q)).map((e) => e.path);
  assert.deepEqual(errs(), ['result.overallReason']);
  q.result.overallReason = 'Back wheel broken';
  assert.deepEqual(errs(), []);
  const a = assetAfterInspection(t, blank, q);
  assert.equal(a.status, 'out_of_service');
  assert.equal(a.lastResult, 'fail');
  assert.match(a.statusReason ?? '', /^Fix: Repair or replace the wheel.*then re-inspect$/);
  q.result.overall = 'pass';
  assert.ok(errs().includes('result.overall'));
});

