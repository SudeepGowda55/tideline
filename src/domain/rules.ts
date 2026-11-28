import { CLASSES, isClericalOrSales, rateOf } from './classes.ts';
import type { AuditReport, RatingLine, StateCode } from './types.ts';

/**
 * Premium-audit remuneration rules, simplified from the NCCI Basic Manual. These are the
 * places where a naive "audited payroll minus declared payroll" is wrong:
 *
 * 1. Overtime premium pay is excluded. Only the extra part is removed: for time and a half,
 *    one third of the overtime pay; for double time, one half.
 * 2. Executive officers count at their actual pay, but never below the state minimum or above
 *    the state maximum. The limits below are ILLUSTRATIVE, not current filed values.
 * 3. Payments to subcontractors without a certificate of insurance on file become payroll of
 *    the class of work they did (here at the full amount paid, the common default when the
 *    labor portion is not separated).
 * 4. Clerical (8810) and outside sales (8742) are standard exceptions: they apply only to
 *    employees who do that work exclusively. An employee with mixed duties goes to the
 *    governing class (the class with the most payroll).
 */

export const OFFICER_LIMITS: Record<StateCode, { min: number; max: number }> = {
  GA: { min: 32_500, max: 130_000 },
  NC: { min: 36_400, max: 145_600 },
  AZ: { min: 35_000, max: 140_000 },
  TN: { min: 30_000, max: 125_000 },
  FL: { min: 39_000, max: 156_000 },
};

export function overtimeExclusion(overtimePay: number, multiplier: number): number {
  if (overtimePay <= 0 || multiplier <= 1) return 0;
  return overtimePay * ((multiplier - 1) / multiplier);
}

export function officerRemuneration(pay: number, state: StateCode): number {
  const { min, max } = OFFICER_LIMITS[state];
  return Math.min(max, Math.max(min, pay));
}

export type RatedLine = { classCode: string; payroll: number; premium: number };
export type AdjustmentNote = { rule: 'overtime' | 'officer_limit' | 'uninsured_sub' | 'clerical_separation'; who: string; classCode: string; amount: number; detail: string };

export type RatedExposure = {
  lines: RatedLine[];
  notes: AdjustmentNote[];
  rawPayroll: number;
  ratedPayroll: number;
  premium: number;
};

function governingClass(totals: Map<string, number>): string {
  let best = '';
  let bestPay = -1;
  for (const [code, pay] of totals) {
    if (isClericalOrSales(code)) continue;
    if (pay > bestPay) {
      best = code;
      bestPay = pay;
    }
  }
  return best || [...totals.keys()][0] || '8810';
}

/** Rated exposure and premium from an audit report, applying the four rules above. */
export function rateAudit(report: AuditReport, emr: number): RatedExposure {
  const state = report.employer.state;
  const notes: AdjustmentNote[] = [];
  const rawByClass = new Map<string, number>();
  for (const e of report.employees) rawByClass.set(e.classCode, (rawByClass.get(e.classCode) ?? 0) + e.grossWages);
  const governing = governingClass(rawByClass);

  const totals = new Map<string, number>();
  const add = (code: string, amount: number) => totals.set(code, (totals.get(code) ?? 0) + amount);
  let raw = 0;

  for (const e of report.employees) {
    raw += e.grossWages;
    let pay = e.grossWages;
    const ot = overtimeExclusion(e.overtimePay, e.overtimeMultiplier);
    if (ot > 0) {
      pay -= ot;
      notes.push({ rule: 'overtime', who: e.name, classCode: e.classCode, amount: -ot, detail: `excluded the premium part of $${Math.round(e.overtimePay).toLocaleString('en-US')} overtime at ${e.overtimeMultiplier}x` });
    }
    if (e.officer) {
      const limited = officerRemuneration(pay, state);
      if (limited !== pay) {
        notes.push({ rule: 'officer_limit', who: e.name, classCode: e.classCode, amount: limited - pay, detail: `officer pay limited to the ${state} ${limited > pay ? 'minimum' : 'maximum'}` });
        pay = limited;
      }
    }
    let code = e.classCode;
    if (isClericalOrSales(code) && e.duties === 'mixed') {
      notes.push({ rule: 'clerical_separation', who: e.name, classCode: governing, amount: pay, detail: `mixed duties, so ${code} does not apply; moved to governing class ${governing}` });
      code = governing;
    }
    add(code, pay);
  }

  for (const s of report.subcontractors) {
    if (s.coiOnFile) continue;
    add(s.workClass, s.amount);
    notes.push({ rule: 'uninsured_sub', who: s.name, classCode: s.workClass, amount: s.amount, detail: 'no certificate of insurance on file, so the payment counts as payroll' });
  }

  return finish(totals, emr, notes, raw);
}

/** Premium for an estimated payroll (deposit premium, endorsement re-estimates, forecasts). */
export function rateLines(lines: RatingLine[] | { classCode: string; payroll: number }[], emr: number): RatedExposure {
  const totals = new Map<string, number>();
  let raw = 0;
  for (const l of lines) {
    totals.set(l.classCode, (totals.get(l.classCode) ?? 0) + l.payroll);
    raw += l.payroll;
  }
  return finish(totals, emr, [], raw);
}

function finish(totals: Map<string, number>, emr: number, notes: AdjustmentNote[], raw: number): RatedExposure {
  const lines: RatedLine[] = [...totals]
    .filter(([, p]) => p > 0)
    .map(([classCode, payroll]) => ({ classCode, payroll: Math.round(payroll), premium: Math.round((payroll / 100) * rateOf(classCode) * emr) }))
    .sort((a, b) => b.premium - a.premium);
  const ratedPayroll = lines.reduce((s, l) => s + l.payroll, 0);
  const premium = lines.reduce((s, l) => s + l.premium, 0);
  return { lines, notes, rawPayroll: Math.round(raw), ratedPayroll, premium };
}

export function classTitle(code: string): string {
  return CLASSES[code]?.title ?? code;
}
