import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rateLines } from '../src/domain/rules.ts';
import type { Policy, Signal, Submission } from '../src/domain/types.ts';
import { classifyLexicon } from '../src/engine/classify.ts';
import { nowcast, type MatchedSignal } from '../src/engine/nowcast.ts';

const insured = { name: 'Oakline Builders LLC', street: '1 Mill Creek Rd', city: 'Raleigh', state: 'NC' as const, zip: '27603', website: 'https://www.oaklinebuilders.example' };
const estimated = [{ classCode: '5645', employees: 8, payroll: 400_000 }, { classCode: '8810', employees: 2, payroll: 90_000 }];
const policy: Policy = { id: 'P', submissionId: 'S', insured, broker: 'B', effective: '2025-01-01', expiry: '2026-01-01', emr: 1, paygo: false, estimated, depositPremium: rateLines(estimated, 1).premium };
const submission: Submission = { id: 'S', receivedAt: '2024-12-05', broker: 'B', applicant: insured, yearsInBusiness: 5, operations: 'Remodeling', rating: estimated, officers: [], usesSubcontractors: false, gia: { decision: 'Eligible', reasons: [] }, classification: { wcCode: '5645', confidence: 0.95, reasoning: '' } };

const sig = (id: string, kind: Signal['kind'], observedAt: string, extra: Partial<Signal>): MatchedSignal => {
  const signal: Signal = { id, kind, observedAt, source: `test://${id}`, confidence: 0.8, subject: insured, ...extra };
  return { signal, ...(signal.text ? { reading: classifyLexicon(signal.text) } : {}) };
};

test('no signals: the forecast centres on the estimate and raises nothing', () => {
  const n = nowcast({ policy, submission, signals: [] }, '2025-07-01');
  assert.equal(n.driver, 'none');
  assert.ok(Math.abs(n.p50 - n.estimatePremium) / n.estimatePremium < 0.03);
  assert.ok(n.p10 < n.p50 && n.p50 < n.p90);
});

test('the range narrows as the term passes', () => {
  const early = nowcast({ policy, submission, signals: [] }, '2025-02-01');
  const late = nowcast({ policy, submission, signals: [] }, '2025-12-01');
  assert.ok(late.p90 - late.p10 < early.p90 - early.p10);
});

test('a team page 60% above the declared headcount is under-declaration', () => {
  const signals = [sig('h1', 'headcount', '2025-02-10', { value: 10 }), sig('h2', 'headcount', '2025-05-10', { value: 16 }), sig('h3', 'headcount', '2025-08-10', { value: 16 })];
  const n = nowcast({ policy, submission, signals }, '2025-09-01');
  assert.equal(n.driver, 'under_declaration');
  assert.ok(n.p50 > n.estimatePremium);
  assert.ok(n.components.find((c) => c.key === 'growth')!.evidence.length > 0);
});

test('roofing work first seen mid-term is a new operation, with quoted evidence', () => {
  const signals = [
    sig('w0', 'website_change', '2025-01-03', { text: 'Our services: Kitchen and bath remodels; Deck builds.' }),
    sig('w1', 'website_change', '2025-05-02', { text: 'Our services: Kitchen and bath remodels; Deck builds; Roof replacement and reroofing.' }),
    sig('j1', 'job_posting', '2025-05-20', { text: 'Oakline Builders is hiring 2 Roofers in Raleigh, NC. Must be comfortable working on steep pitch roofs and tear-offs.' }),
    sig('p1', 'permit', '2025-06-15', { text: 'Residential reroof, full tear-off at 9 Elm St, Raleigh. Contractor: Oakline Builders.', value: 20_000 }),
  ];
  const n = nowcast({ policy, submission, signals }, '2025-08-01');
  assert.equal(n.driver, 'new_operations');
  const c = n.components.find((x) => x.driver === 'new_operations')!;
  for (const id of c.evidence) assert.ok(n.evidence.find((e) => e.id === id)!.quote.length > 0);
});

test('a permit naming a subcontractor with no certificate adds expected payroll', () => {
  const signals = [sig('p1', 'permit', '2025-03-01', { text: 'Interior remodel, framing and finish carpentry at 4 Oak St, Raleigh. Contractor: Oakline Builders. Subcontractors listed: Metro Workforce.', value: 300_000, data: { subcontractors: ['Metro Workforce'] } })];
  const n = nowcast({ policy, submission, signals }, '2025-11-01');
  const sub = n.components.find((c) => c.driver === 'uninsured_subcontractors');
  assert.ok(sub && sub.expectedDelta > 0);
  const covered = nowcast({ policy, submission, signals: [...signals, sig('c1', 'coi_on_file', '2025-03-10', { data: { subcontractor: 'Metro Workforce' } })] }, '2025-11-01');
  assert.equal(covered.components.find((c) => c.driver === 'uninsured_subcontractors'), undefined);
});
