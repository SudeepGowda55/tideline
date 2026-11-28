import { CLASSES, isClericalOrSales } from '../domain/classes.ts';
import { rateAudit, rateLines } from '../domain/rules.ts';
import type { AuditReport, Policy, RatingLine, Submission } from '../domain/types.ts';

/**
 * Closing the loop: what audits teach underwriting.
 *
 * Every completed audit is compared with what was declared, and the difference is explained
 * from the audit itself (the same class-code comparison CHRIS reports), not from any label:
 *   - a class on the audit the policy never carried: misclassification if Classification had
 *     proposed it at submission, otherwise a new operation
 *   - payments to subcontractors without certificates
 *   - payroll growth in classes already on the policy
 *   - a lower audit than estimate: return premium
 *
 * Then segments of the book (broker, broker x trade family, "Classification disagreed with the
 * application", "declared no subcontractors") are tested for an additional-premium rate above
 * the book's. A segment becomes a suggested GIA guideline only when the lower bound of its
 * 95% Wilson interval clears the book rate, so three unlucky audits don't make a rule.
 */

export type AuditFinding = 'misclassification' | 'new_operations' | 'uninsured_subcontractors' | 'payroll_growth' | 'return_premium' | 'in_line';

export type AuditOutcome = {
  policyId: string;
  broker: string;
  family: string;
  completedAt: string;
  estimatePremium: number;
  auditPremium: number;
  variance: number;
  additional: boolean;
  findings: AuditFinding[];
  classificationDisagreed: boolean;
  declaredNoSubs: boolean;
};

export function auditOutcome(policy: Policy, submission: Submission, estimate: RatingLine[], report: AuditReport): AuditOutcome {
  const rated = rateAudit(report, policy.emr);
  const estimatePremium = rateLines(estimate, policy.emr).premium;
  const variance = rated.premium - estimatePremium;
  const material = Math.max(500, 0.1 * estimatePremium);
  const declared = new Map(estimate.map((l) => [l.classCode, l.payroll]));
  const findings = new Set<AuditFinding>();

  // Clerical/sales payroll that moved into a field class (officers excluded on both sides:
  // they are declared at full pay but capped at audit).
  const officerOffice = submission.officers.filter((o) => o.included).reduce((s, o) => s + o.payroll, 0);
  const declaredOffice = Math.max(0, [...declared].filter(([c]) => isClericalOrSales(c)).reduce((s, [, p]) => s + p, 0) - (declared.has('8810') ? officerOffice : 0));
  const auditedOffice = report.employees.filter((e) => !e.officer && isClericalOrSales(e.classCode) && e.duties !== 'mixed').reduce((s, e) => s + e.grossWages, 0);
  const shift = Math.max(0, declaredOffice - auditedOffice);
  const shifted = shift > 5000 && shift > 0.3 * declaredOffice;

  let fieldGrowth = 0;
  let declaredFieldPay = 0;
  for (const [code, pay] of declared) {
    if (isClericalOrSales(code)) continue;
    declaredFieldPay += pay;
    fieldGrowth += Math.max(0, (rated.lines.find((l) => l.classCode === code)?.payroll ?? 0) - pay);
  }
  for (const line of rated.lines) {
    if (declared.has(line.classCode) || isClericalOrSales(line.classCode)) continue;
    const fromSubs = rated.notes.filter((n) => n.rule === 'uninsured_sub' && n.classCode === line.classCode).reduce((s, n) => s + n.amount, 0);
    const own = line.payroll - fromSubs;
    if (own < 1000) continue;
    if (line.classCode === submission.classification.wcCode || shifted) findings.add('misclassification');
    else findings.add('new_operations');
  }
  if (shifted) {
    findings.add('misclassification');
    fieldGrowth -= shift;
  }
  if (rated.notes.some((n) => n.rule === 'uninsured_sub')) {
    findings.add('uninsured_subcontractors');
    fieldGrowth -= rated.notes.filter((n) => n.rule === 'uninsured_sub').reduce((s, n) => s + n.amount, 0);
  }
  if (fieldGrowth > 0.15 * declaredFieldPay) findings.add('payroll_growth');
  if (variance < -material) findings.add('return_premium');
  if (!findings.size) findings.add('in_line');

  const governing = [...declared].filter(([c]) => !isClericalOrSales(c)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? submission.classification.wcCode;
  const declaredField = new Set(estimate.filter((l) => !isClericalOrSales(l.classCode)).map((l) => l.classCode));
  const declaredTotal = [...declared.values()].reduce((s, p) => s + p, 0);
  const wc = submission.classification.wcCode;
  return {
    policyId: policy.id,
    broker: policy.broker,
    family: CLASSES[governing]?.family ?? 'office',
    completedAt: report.completedAt,
    estimatePremium,
    auditPremium: rated.premium,
    variance,
    additional: variance > material,
    findings: [...findings],
    // Same test the nowcast uses: Classification proposed a field class the application either
    // left out or put a minority of payroll in.
    classificationDisagreed: submission.classification.confidence >= 0.8 && !isClericalOrSales(wc) && (!declaredField.has(wc) || declaredOffice / Math.max(1, declaredTotal) >= 0.5),
    declaredNoSubs: !submission.usesSubcontractors,
  };
}

export type GuidelineRule = {
  id: string;
  condition: string;
  action: string;
  rationale: string;
  support: number;
  additionalRate: number;
  bookRate: number;
  lowerBound: number;
  meanAuditToEstimate: number;
  premiumFound: number;
};

type Segment = { condition: string; action: (o: AuditOutcome[]) => string; members: (o: AuditOutcome) => boolean; label: string };

/** Wilson score interval lower bound at 95%. */
export function wilsonLower(successes: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return (centre - margin) / denom;
}

export function learnRules(outcomes: AuditOutcome[], minSupport = 4): { rules: GuidelineRule[]; bookRate: number; audited: number } {
  const bookRate = outcomes.length ? outcomes.filter((o) => o.additional).length / outcomes.length : 0;
  const segments: Segment[] = [];
  const dominant = (os: AuditOutcome[]) => {
    const counts = new Map<AuditFinding, number>();
    for (const o of os) for (const f of o.findings) if (f !== 'in_line' && f !== 'return_premium') counts.set(f, (counts.get(f) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const actionFor = (os: AuditOutcome[]): string => {
    switch (dominant(os)) {
      case 'payroll_growth': return 'Refer: verify payroll against the last four quarterly Form 941 filings before binding; schedule a mid-term payroll check';
      case 'misclassification': return "Refer: rate on Classification's code unless the insured documents clerical/sales-only duties";
      case 'new_operations': return 'Refer: ask about planned operations; enable in-term operations monitoring';
      case 'uninsured_subcontractors': return 'Require certificates of insurance for all subcontractors at binding; follow up on permits naming subcontractors';
      default: return 'Refer for underwriter review';
    }
  };
  for (const broker of new Set(outcomes.map((o) => o.broker))) {
    segments.push({ label: `broker ${broker}`, condition: `broker == "${broker}"`, members: (o) => o.broker === broker, action: actionFor });
    for (const family of new Set(outcomes.map((o) => o.family))) {
      segments.push({ label: `${broker}, ${family}`, condition: `broker == "${broker}" AND governing_class_family == "${family}"`, members: (o) => o.broker === broker && o.family === family, action: actionFor });
    }
  }
  segments.push({ label: 'Classification disagreed', condition: 'classification.confidence >= 0.80 AND (classification.wc_code NOT IN declared_field_classes OR clerical_sales_share_of_payroll >= 0.50)', members: (o) => o.classificationDisagreed, action: actionFor });
  segments.push({ label: 'declared no subcontractors', condition: 'uses_subcontractors == false AND governing_class_family == "contractor"', members: (o) => o.declaredNoSubs && o.family === 'contractor', action: actionFor });

  const rules: GuidelineRule[] = [];
  for (const seg of segments) {
    const m = outcomes.filter(seg.members);
    if (m.length < minSupport) continue;
    const ap = m.filter((o) => o.additional).length;
    const lower = wilsonLower(ap, m.length);
    if (lower <= bookRate) continue;
    rules.push({
      id: '',
      condition: seg.condition,
      action: seg.action(m),
      rationale: `${ap} of ${m.length} audits in this segment found additional premium (book: ${Math.round(bookRate * 100)}%); main finding: ${(dominant(m) ?? 'mixed').replace(/_/g, ' ')}.`,
      support: m.length,
      additionalRate: round2(ap / m.length),
      bookRate: round2(bookRate),
      lowerBound: round2(lower),
      meanAuditToEstimate: round2(m.reduce((s, o) => s + o.auditPremium / o.estimatePremium, 0) / m.length),
      premiumFound: Math.round(m.filter((o) => o.additional).reduce((s, o) => s + o.variance, 0)),
    });
  }
  // A broker x family rule that is no stronger than its broker rule adds nothing.
  const kept = rules.filter((r) => !(r.condition.includes(' AND governing_class_family') && r.condition.startsWith('broker') && rules.some((b) => b.condition === r.condition.split(' AND ')[0] && b.lowerBound >= r.lowerBound)));
  kept.sort((a, b) => b.lowerBound - a.lowerBound);
  kept.forEach((r, i) => (r.id = `TL-${String(i + 1).padStart(3, '0')}`));
  return { rules: kept, bookRate, audited: outcomes.length };
}

/** The rules as CSV, one of the file types GIA accepts guidelines in (PDF, Excel or CSV). The column layout is Tideline's own. */
export function rulesToCsv(rules: GuidelineRule[], asOf: string): string {
  const head = ['rule_id', 'line_of_business', 'condition', 'action', 'rationale', 'support_n', 'additional_premium_rate', 'book_rate', 'wilson_lower_95', 'mean_audit_to_estimate', 'premium_found_usd', 'learned_as_of'];
  const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [head.join(','), ...rules.map((r) => [r.id, 'WC', r.condition, r.action, r.rationale, r.support, r.additionalRate, r.bookRate, r.lowerBound, r.meanAuditToEstimate, r.premiumFound, asOf].map(esc).join(','))].join('\n') + '\n';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
