import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultEndDate, invoiceFileKinds, matchSite, parsePiLine, quarterState, splitIntoQuarters, type QuarterFacts, type SiteRef } from './index.ts';

const SITES: SiteRef[] = [
  { id: '1', name: 'ETV Parcel 9', city: 'Bengaluru' }, { id: '2', name: 'ETV 8D', city: 'Bengaluru' }, { id: '3', name: 'ETV Parcel 5', city: 'Bengaluru' },
  { id: '4', name: 'NKP', city: 'Mumbai' }, { id: '5', name: 'Platina 3', city: 'Bengaluru' }, { id: '6', name: 'Windsor', city: 'Bengaluru' },
  { id: '7', name: 'Embassy Oxygen', city: 'Noida' }, { id: '8', name: 'JPMT', city: 'Mumbai' },
];

test('reads a JLL PI line', () => {
  const i = parsePiLine('Location City: Bengaluru\nLocation Name: ETV Parcel 9\nTier: 3\nTotal Equipments: 56\nSOW As per Annexure A');
  assert.deepEqual(i, { city: 'Bengaluru', locationName: 'ETV Parcel 9', tier: 3, totalEquipments: 56 });
});

test('matches PI locations to sites, including the names clients use', () => {
  assert.equal(matchSite({ city: 'Bengaluru', locationName: 'ETV Parcel 9' }, SITES)?.id, '1');
  assert.equal(matchSite({ city: 'Bangalore', locationName: 'ETV Parcel 8' }, SITES)?.id, '2');
  assert.equal(matchSite({ city: 'Mumbai', locationName: 'Nirlon Knowledge Park' }, SITES)?.id, '4');
  assert.equal(matchSite({ city: 'Bengaluru', locationName: 'Sattva Windsor' }, SITES)?.id, '6');
  assert.equal(matchSite({ city: 'Mumbai', locationName: 'Somewhere New' }, SITES), null);
  // Zoho PIs sometimes carry the wrong city ("Paradigm Tower, Hyderabad" for the Mumbai site): a unique name still wins.
  const withParadigm = [...SITES, { id: '9', name: 'Paradigm', city: 'Mumbai' }];
  assert.equal(matchSite({ city: 'Hyderabad', locationName: 'Paradigm Tower' }, withParadigm)?.id, '9');
});

test('splits a PO into four equal quarterly instalments from its start quarter', () => {
  const q = splitIntoQuarters(40000, '2026-10-17');
  assert.deepEqual(q.map((x) => x.amount), [10000, 10000, 10000, 10000]);
  assert.deepEqual(q.map((x) => x.quarter.key), ['2026-Q3', '2026-Q4', '2027-Q1', '2027-Q2']);
  assert.deepEqual(splitIntoQuarters(133000, '2026-10-17').map((x) => x.amount), [33250, 33250, 33250, 33250]);
  const odd = splitIntoQuarters(100, '2026-04-01');
  assert.equal(odd.reduce((s, x) => s + x.amount, 0), 100);
  assert.equal(defaultEndDate('2026-10-17'), '2027-10-16');
});

const base: QuarterFacts = { visitPlanned: false, unitsTotal: 6, unitsInspected: 0, reportReady: false, wccSentOn: null, wccSignedOn: null, invoice: null };

test('each quarter moves through the steps by itself', () => {
  assert.equal(quarterState(base).stage, 'due');
  assert.equal(quarterState({ ...base, visitPlanned: true }).stage, 'scheduled');
  assert.equal(quarterState({ ...base, unitsInspected: 6 }).stage, 'inspected');
  assert.equal(quarterState({ ...base, unitsInspected: 6, reportReady: true }).stage, 'report_ready');
  const sent = quarterState({ ...base, unitsInspected: 6, reportReady: true, wccSentOn: '2026-12-01' }, '2026-12-05');
  assert.equal(sent.stage, 'wcc_sent'); assert.equal(sent.alert?.level, 'late');
  assert.equal(quarterState({ ...base, wccSignedOn: '2026-12-02' }).stage, 'wcc_signed');
});

test('an invoice must be submitted within 10 days of its date', () => {
  const inv = { number: '2026-01-600', date: '2026-12-01', status: 'draft', submittedOn: null, balance: 1000, total: 1000 };
  const s = quarterState({ ...base, invoice: inv }, '2026-12-07');
  assert.equal(s.stage, 'invoice_drafted'); assert.equal(s.alert?.text, 'Submit invoice in 4 days'); assert.equal(s.alert?.level, 'ok');
  assert.equal(quarterState({ ...base, invoice: inv }, '2026-12-13').alert?.level, 'late');
  assert.equal(quarterState({ ...base, invoice: { ...inv, status: 'sent' } }).stage, 'invoice_submitted');
  assert.equal(quarterState({ ...base, invoice: { ...inv, status: 'paid', balance: 0 } }).stage, 'paid');
});

test('PO numbers match however they were typed', async () => {
  const { poKey } = await import('./index.ts');
  assert.equal(poKey('6572850 - OP - 4470300046'), poKey('4470300046'));
  assert.equal(poKey('6566790-OP-4470300005'), '4470300005');
  assert.equal(poKey(''), '');
});

test('invoice files are recognised by name', () => {
  assert.deepEqual(invoiceFileKinds('PO - 2026-01-553.pdf'), ['po']);
  assert.deepEqual(invoiceFileKinds('6567134.pdf'), ['po']);
  assert.deepEqual(invoiceFileKinds('Invoice 2026-01-593 signed.pdf'), ['invoice']);
  assert.deepEqual(invoiceFileKinds('WCC_ThinkHealthcareSafety_6570080_Equipment Inspection Report_ETV_5_Bengaluru.pdf'), ['wcc', 'report']);
  assert.deepEqual(invoiceFileKinds('Bengaluru - Windsor - Work Completion Certificate - signed 30 Nov 2026.pdf'), ['wcc_signed']);
  assert.deepEqual(invoiceFileKinds('25112026-200640_ETV_8D_Bengaluru.pdf'), []);
});
