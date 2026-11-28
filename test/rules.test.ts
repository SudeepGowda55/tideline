import assert from 'node:assert/strict';
import { test } from 'node:test';
import { officerRemuneration, overtimeExclusion, rateAudit, rateLines } from '../src/domain/rules.ts';
import type { AuditReport } from '../src/domain/types.ts';

const employer = { name: 'Test Roofing LLC', street: '1 Main St', city: 'Atlanta', state: 'GA' as const, zip: '30318' };
const report = (over: Partial<AuditReport>): AuditReport => ({ id: 'A1', completedAt: '2026-03-01', employer, periodStart: '2025-01-01', periodEnd: '2026-01-01', employees: [], subcontractors: [], form941Wages: 0, ...over });

test('overtime: only the premium part is excluded', () => {
  assert.equal(overtimeExclusion(1500, 1.5), 500); // time and a half: one third
  assert.equal(overtimeExclusion(2000, 2), 1000); // double time: one half
  assert.equal(overtimeExclusion(1000, 1), 0);
});

test('officer pay is held between the state minimum and maximum', () => {
  assert.equal(officerRemuneration(250_000, 'GA'), 130_000);
  assert.equal(officerRemuneration(10_000, 'GA'), 32_500);
  assert.equal(officerRemuneration(90_000, 'GA'), 90_000);
});

test('premium = payroll / 100 x rate x experience mod', () => {
  const r = rateLines([{ classCode: '5551', employees: 1, payroll: 100_000 }], 1.1);
  assert.equal(r.premium, Math.round(1000 * 11.85 * 1.1));
});

test('audit applies all four rules', () => {
  const r = rateAudit(report({
    employees: [
      { name: 'Roofer', classCode: '5551', duties: 'field', officer: false, grossWages: 61_500, overtimePay: 1_500, overtimeMultiplier: 1.5 },
      { name: 'Clerk who also visits sites', classCode: '8810', duties: 'mixed', officer: false, grossWages: 40_000, overtimePay: 0, overtimeMultiplier: 1.5 },
      { name: 'Owner', classCode: '8810', duties: 'clerical', officer: true, grossWages: 200_000, overtimePay: 0, overtimeMultiplier: 1.5 },
    ],
    subcontractors: [
      { name: 'Insured Sub', amount: 30_000, coiOnFile: true, workClass: '5551' },
      { name: 'Uninsured Sub', amount: 20_000, coiOnFile: false, workClass: '5551' },
    ],
  }), 1);
  const roofing = r.lines.find((l) => l.classCode === '5551')!;
  // 61,500 - 500 overtime premium + 40,000 mixed-duty clerk + 20,000 uninsured sub
  assert.equal(roofing.payroll, 121_000);
  assert.equal(r.lines.find((l) => l.classCode === '8810')!.payroll, 130_000); // officer capped
  assert.deepEqual(new Set(r.notes.map((n) => n.rule)), new Set(['overtime', 'clerical_separation', 'officer_limit', 'uninsured_sub']));
});
