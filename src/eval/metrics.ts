import type { Truth } from '../data/generate.ts';
import { addDays, addMonths, daysBetween } from '../lib/dates.ts';
import type { Engine } from '../pipeline/engine.ts';

/**
 * Scores the engine against the planted ground truth. Nothing here feeds back into the engine.
 * The data is synthetic, so these numbers show the method works end to end and how it would
 * be measured on a carrier's real audited book; they are not a claim about real-world accuracy.
 */

export type Metrics = Awaited<ReturnType<typeof evaluate>>;

export function evaluate(engine: Engine, truth: Truth) {
  const ctx = engine.contexts();
  const policies = [...ctx.values()].map((c) => c.policy);

  // 1. Entity resolution.
  const matches = engine.store.matches();
  let tp = 0, fp = 0, fn = 0, review = 0, reviewTrue = 0;
  for (const [id, m] of matches) {
    const t = truth.signals[id] ?? null;
    if (m.status === 'review') { review++; if (t) reviewTrue++; continue; }
    const pred = m.status === 'matched' ? m.policyId : null;
    if (pred && pred === t) tp++;
    else if (pred) fp++;
    else if (t) fn++;
  }
  const matching = { signals: matches.size, autoMatched: tp + fp, correct: tp, wrong: fp, missed: fn, sentToReview: review, reviewWereTrue: reviewTrue, precision: r3(tp / Math.max(1, tp + fp)), recall: r3(tp / Math.max(1, tp + fn + reviewTrue)) };

  // 2. Reading operations from text.
  const readings = engine.store.readings();
  let found = 0, total = 0;
  for (const [id, cls] of Object.entries(truth.signalClass)) {
    const r = readings.get(id);
    if (!r) continue;
    total++;
    if (r.codes.some((c) => c.classCode === cls && c.confidence >= 0.5)) found++;
  }
  const reading = { textSignals: total, trueClassFound: found, recall: r3(found / Math.max(1, total)), method: [...readings.values()][0]?.method ?? 'none' };

  // 3. Forecast quality at fixed points in each policy's term.
  const checkpoints = [3, 6, 9, 12].map((months) => {
    let absP50 = 0, absEst = 0, covered = 0, driverRight = 0, alertTp = 0, alertFp = 0, alertFn = 0;
    for (const p of policies) {
      const asOf = months === 12 ? addDays(p.expiry, -1) : addMonths(p.effective, months);
      const n = engine.nowcast(p.id, asOf)!;
      const t = truth.policies[p.id]!;
      absP50 += Math.abs(n.p50 - t.auditPremium) / t.auditPremium;
      absEst += Math.abs(n.estimatePremium - t.auditPremium) / t.auditPremium;
      if (t.auditPremium >= n.p10 && t.auditPremium <= n.p90) covered++;
      const alerted = n.driver !== 'none';
      const should = t.expectedDriver !== 'none';
      if (alerted && should) alertTp++;
      else if (alerted) alertFp++;
      else if (should) alertFn++;
      if ((alerted ? n.driver : 'none') === t.expectedDriver) driverRight++;
    }
    const k = policies.length;
    return { months, errorForecastPct: r1((absP50 / k) * 100), errorEstimatePct: r1((absEst / k) * 100), rangeCoversAudit: covered, driverCorrect: driverRight, alertPrecision: r3(alertTp / Math.max(1, alertTp + alertFp)), alertRecall: r3(alertTp / Math.max(1, alertTp + alertFn)), policies: k };
  });

  // 4. Lead time: first month the correct alert appears and stays until expiry.
  // Misclassification is visible at binding (Classification disagreed with the application),
  // so it is reported separately: the in-term figures cover only what happened after binding.
  const leads: number[] = [];
  let caughtBeforeExpiry = 0, shouldAlert = 0, recoverable = 0, recoveredEarly = 0;
  const atBind = { policies: 0, caughtAtBinding: 0, premiumMovement: 0 };
  for (const p of policies) {
    const t = truth.policies[p.id]!;
    if (t.expectedDriver === 'none') continue;
    if (t.expectedDriver === 'misclassification') {
      atBind.policies++;
      atBind.premiumMovement += Math.abs(t.auditPremium - engine.nowcast(p.id, addDays(p.expiry, -1))!.estimatePremium);
      if (engine.nowcast(p.id, addMonths(p.effective, 1))!.driver === 'misclassification') atBind.caughtAtBinding++;
      continue;
    }
    shouldAlert++;
    const audit = ctx.get(p.id)!.audit!;
    const variance = Math.abs(t.auditPremium - engine.nowcast(p.id, addDays(p.expiry, -1))!.estimatePremium);
    recoverable += variance;
    let first: string | null = null;
    for (let m = 1; m <= 12; m++) {
      const asOf = m === 12 ? addDays(p.expiry, -1) : addMonths(p.effective, m);
      const right = engine.nowcast(p.id, asOf)!.driver === t.expectedDriver;
      if (right && !first) first = asOf;
      if (!right) first = null;
    }
    if (first) {
      caughtBeforeExpiry++;
      leads.push(daysBetween(first, audit.completedAt));
      if (daysBetween(first, p.expiry) >= 90) recoveredEarly += variance;
    }
  }
  leads.sort((a, b) => a - b);
  const lead = { scope: 'in-term drivers: growth, new operations, uninsured subcontractors, return premium', shouldAlert, caughtBeforeExpiry, medianDaysBeforeAudit: leads.length ? leads[Math.floor(leads.length / 2)]! : 0, minDays: leads[0] ?? 0, maxDays: leads.at(-1) ?? 0, premiumMovement: Math.round(recoverable), flaggedAtLeast90DaysBeforeExpiry: Math.round(recoveredEarly), atBinding: { ...atBind, premiumMovement: Math.round(atBind.premiumMovement) } };

  // 5. Overtime trap: a naive projection of gross pay-as-you-go wages vs Tideline.
  let naiveFalse = 0, tidelineFalse = 0, otPolicies = 0;
  for (const p of policies) {
    if (truth.policies[p.id]!.scenario !== 'overtime_heavy') continue;
    otPolicies++;
    const n = engine.nowcast(p.id, addMonths(p.effective, 8))!;
    if (n.naivePaygoPremium !== null && n.naivePaygoPremium - n.estimatePremium > n.material) naiveFalse++;
    if (n.driver !== 'none') tidelineFalse++;
  }
  const overtime = { policies: otPolicies, naiveFalseAlarms: naiveFalse, tidelineFalseAlarms: tidelineFalse };

  // 6. Audit selection: auditing the top quarter by forecast vs by premium size.
  const atExpiry = policies.map((p) => {
    const n = engine.nowcast(p.id, addDays(p.expiry, -1))!;
    return { score: n.expectedAbsVariance, size: n.estimatePremium, actual: Math.abs(truth.policies[p.id]!.auditPremium - n.estimatePremium) };
  });
  const totalMove = atExpiry.reduce((s, x) => s + x.actual, 0);
  const top = Math.ceil(atExpiry.length / 4);
  const share = (key: 'score' | 'size') => [...atExpiry].sort((a, b) => b[key] - a[key]).slice(0, top).reduce((s, x) => s + x.actual, 0) / totalMove;
  const auditSelection = { auditTopQuarter: top, capturedByForecast: r3(share('score')), capturedByPremiumSize: r3(share('size')), capturedAtRandom: 0.25 };

  // 7. What the loop learned, and when.
  const months = monthsBetween(policies);
  const firstLearned = new Map<string, string>();
  for (const m of months) for (const r of engine.book(m).feedback.rules) if (!firstLearned.has(r.condition)) firstLearned.set(r.condition, m);
  const feedback = [...firstLearned].map(([condition, asOf]) => ({ condition, firstLearned: asOf }));

  return { matching, reading, checkpoints, lead, overtime, auditSelection, feedback };
}

export function monthsBetween(policies: { effective: string }[], until = '2026-10-01'): string[] {
  const start = policies.map((p) => p.effective).sort()[0]!;
  const out: string[] = [];
  for (let m = start; m <= until; m = addMonths(m, 1)) out.push(m);
  return out;
}

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}
function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
