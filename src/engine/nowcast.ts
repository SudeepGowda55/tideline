import { CLASSES, isClericalOrSales } from '../domain/classes.ts';
import { OFFICER_LIMITS, overtimeExclusion, rateAudit, rateLines } from '../domain/rules.ts';
import type { AuditReport, Driver, Policy, RatingLine, Signal, Submission } from '../domain/types.ts';
import { addDays, daysBetween, termFraction } from '../lib/dates.ts';
import { hash32, rng } from '../lib/rng.ts';
import type { OpsReading } from './classify.ts';

/**
 * Audit nowcast: as of any date in the term, what will the premium audit find?
 *
 * The forecast starts from what the business declared (or its latest endorsement) and adjusts
 * it with what has been observed since, one module per way an audit moves:
 *
 *   payroll reports    pay-as-you-go actuals so far, overtime premium excluded, rest projected
 *   headcount          team-page headcount vs the employees declared         -> growth / shrink
 *   new operations     work in a class the policy doesn't carry, first seen after binding
 *   misclassification  Classification's code disagreed at submission, and evidence agrees with it
 *   uninsured subs     permits name subcontractors with no certificate on file
 *   officer limits     declared officer pay above the state maximum
 *
 * Each module is uncertain, so the forecast is a Monte Carlo over the modules' parameters and
 * yields a P10/P50/P90 range. Every module's expected effect cites the evidence it used.
 */

export type Evidence = { id: string; kind: string; signalId?: string; source: string; observedAt: string; quote: string; note: string };
export type Component = { key: string; driver: Driver; label: string; expectedDelta: number; probability: number; evidence: string[] };

export type Nowcast = {
  policyId: string;
  asOf: string;
  status: 'in_term' | 'awaiting_audit' | 'audited';
  termElapsed: number;
  estimatePremium: number;
  depositPremium: number;
  p10: number;
  p50: number;
  p90: number;
  mean: number;
  pAdditional: number;
  pReturn: number;
  /** Expected |audit - estimate|, for ranking audits. */
  expectedAbsVariance: number;
  material: number;
  driver: Driver;
  components: Component[];
  evidence: Evidence[];
  byClass: { classCode: string; estimate: number; expected: number }[];
  naivePaygoPremium: number | null;
  audit: { premium: number; variance: number; notes: number } | null;
};

export type MatchedSignal = { signal: Signal; reading?: OpsReading };
export type PolicyContext = { policy: Policy; submission: Submission; signals: MatchedSignal[]; audit?: AuditReport };

const SAMPLES = 400;
const NOISE_BAND = 0.12;

type Lines = Map<string, number>;

export function nowcast(ctx: PolicyContext, asOf: string): Nowcast {
  const { policy, submission } = ctx;
  const inTerm = (s: Signal) => s.observedAt <= asOf && s.observedAt >= addDays(policy.effective, -1) && s.observedAt < policy.expiry;
  const signals = ctx.signals.filter((m) => inTerm(m.signal));
  const T = termFraction(policy.effective, policy.expiry, asOf);
  const at = (iso: string) => termFraction(policy.effective, policy.expiry, iso);
  const evidence: Evidence[] = [];
  const cite = (e: Omit<Evidence, 'id'>): string => {
    const id = `E${evidence.length + 1}`;
    evidence.push({ id, ...e });
    return id;
  };
  const components: Component[] = [];

  // 1. The estimate the carrier holds today: original, or the latest endorsement.
  let estimate: RatingLine[] = policy.estimated;
  let endorsedAt: string | null = null;
  for (const m of signals) {
    if (m.signal.kind !== 'endorsement') continue;
    const lines = (m.signal.data?.estimated ?? null) as RatingLine[] | null;
    if (!lines) continue;
    estimate = lines;
    endorsedAt = m.signal.observedAt;
    cite({ kind: 'endorsement', signalId: m.signal.id, source: m.signal.source, observedAt: m.signal.observedAt, quote: String(m.signal.data?.reason ?? 'Endorsement'), note: `Estimated payroll revised to $${fmt(sumLines(lines))}; growth up to this date is disclosed.` });
  }
  const estimatePremium = rateLines(estimate, policy.emr).premium;
  const base: Lines = toMap(estimate);
  const policyClasses = new Set(estimate.map((l) => l.classCode));
  const officeClasses = [...policyClasses].filter(isClericalOrSales);
  const fieldClasses = [...policyClasses].filter((c) => !isClericalOrSales(c));
  const governing = fieldClasses.sort((a, b) => (base.get(b) ?? 0) - (base.get(a) ?? 0))[0] ?? [...policyClasses][0]!;

  // 2. Officer limits: the audit will cap officer pay at the state maximum.
  const limit = OFFICER_LIMITS[policy.insured.state];
  const officerClass = policyClasses.has('8810') ? '8810' : governing;
  let officerPayroll = 0;
  let officerExcess = 0;
  for (const o of submission.officers) {
    if (!o.included) continue;
    officerPayroll += Math.min(o.payroll, limit.max);
    if (o.payroll > limit.max) {
      const excess = o.payroll - limit.max;
      officerExcess += excess;
      base.set(officerClass, Math.max(0, (base.get(officerClass) ?? 0) - excess));
      const id = cite({ kind: 'submission', source: `submission:${submission.id}#officers`, observedAt: submission.receivedAt, quote: `${o.name}, officer, $${fmt(o.payroll)}`, note: `${policy.insured.state} maximum for officers is $${fmt(limit.max)}, so the audit counts $${fmt(limit.max)}.` });
      components.push({ key: 'officer_limit', driver: 'none', label: 'Officer pay above state maximum', expectedDelta: -premiumOf(new Map([[officerClass, excess]]), policy.emr), probability: 1, evidence: [id] });
    }
  }

  // 3. Pay-as-you-go actuals.
  const reports = signals.filter((m) => m.signal.kind === 'payroll_report').map((m) => m.signal).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  let paygoLines: Lines | null = null;
  let paygoSd = 0;
  let naivePaygoPremium: number | null = null;
  if (policy.paygo && reports.length) {
    const reported: Lines = new Map();
    const reportedGross: Lines = new Map();
    let excluded = 0;
    const monthly: Lines[] = [];
    for (const rep of reports) {
      const byClass = (rep.data?.byClass ?? {}) as Record<string, { gross: number; overtime: number }>;
      const mult = Number(rep.data?.overtimeMultiplier ?? 1.5);
      const month: Lines = new Map();
      for (const [code, v] of Object.entries(byClass)) {
        const ex = overtimeExclusion(v.overtime, mult);
        excluded += ex;
        add(reported, code, v.gross - ex);
        add(reportedGross, code, v.gross);
        month.set(code, v.gross - ex);
      }
      monthly.push(month);
    }
    const k = Math.min(12, reports.length);
    const recent = monthly.slice(-2);
    const weights = recent.length === 2 ? [0.3, 0.7] : [1];
    const projected: Lines = new Map(reported);
    const projectedGross: Lines = new Map(reportedGross);
    for (const code of new Set(recent.flatMap((m) => [...m.keys()]))) {
      const avg = recent.reduce((s, m, i) => s + (m.get(code) ?? 0) * weights[i]!, 0);
      add(projected, code, avg * (12 - k));
      add(projectedGross, code, (avg * (12 - k) * (reportedGross.get(code) ?? 0)) / Math.max(1, reported.get(code) ?? 1));
    }
    // Payroll providers report officers at full pay; the audit applies the state maximum.
    if (officerExcess) projected.set(officerClass, Math.max(0, (projected.get(officerClass) ?? 0) - officerExcess));
    paygoLines = projected;
    paygoSd = 0.03 + 0.08 * ((12 - k) / 12);
    naivePaygoPremium = premiumOf(projectedGross, policy.emr);
    const last = reports.at(-1)!;
    const onPolicy: Lines = new Map([...projected].filter(([c]) => policyClasses.has(c)));
    const offPolicy: Lines = new Map([...projected].filter(([c]) => !policyClasses.has(c)));
    const delta = premiumOf(onPolicy, policy.emr) - premiumOf(base, policy.emr);
    const id = cite({ kind: 'payroll_report', signalId: last.id, source: last.source, observedAt: last.observedAt, quote: `${k} monthly payroll reports, $${fmt(sumMap(reportedGross))} gross`, note: `$${fmt(excluded)} of overtime premium excluded; ${12 - k} months projected, weighted to the latest.` });
    components.push({ key: 'paygo', driver: delta >= 0 ? 'under_declaration' : 'return_premium', label: 'Pay-as-you-go actuals vs estimate', expectedDelta: delta, probability: 1, evidence: [id] });
    for (const [code, pay] of offPolicy) {
      if (pay < 1000) continue;
      components.push({ key: `new_ops_paygo_${code}`, driver: 'new_operations', label: `New operation in payroll reports: ${CLASSES[code]?.title ?? code}`, expectedDelta: premiumOf(new Map([[code, pay]]), policy.emr), probability: 1, evidence: [id] });
    }
  }

  // 4. Headcount (annual-estimate policies; PAYGO already sees payroll).
  const declaredHeads = estimate.reduce((s, l) => s + l.employees, 0);
  const fieldHeads = estimate.filter((l) => !isClericalOrSales(l.classCode)).reduce((s, l) => s + l.employees, 0) || declaredHeads;
  const heads = signals.filter((m) => m.signal.kind === 'headcount' && (!endorsedAt || m.signal.observedAt > endorsedAt)).map((m) => m.signal).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  let rho = 1;
  let rhoSd = 0.05;
  let tChange = endorsedAt ? at(endorsedAt) : 0;
  const headIds: string[] = [];
  if (!paygoLines && heads.length && declaredHeads > 0) {
    const ratios = heads.map((h) => (h.value ?? declaredHeads) / declaredHeads);
    // The latest reading leads; the one before only steadies it when nothing has moved.
    const latest = ratios.slice(-2);
    const last = latest.at(-1)!;
    const observed = Math.abs(last - 1) >= NOISE_BAND || latest.length === 1 ? last : (latest[0]! + last) / 2;
    rho = Math.abs(observed - 1) < NOISE_BAND ? 1 + (observed - 1) * 0.3 : observed;
    rhoSd = 0.09 / Math.sqrt(latest.length);
    const firstMove = heads.findIndex((_, i) => Math.abs(ratios[i]! - 1) >= NOISE_BAND && Math.sign(ratios[i]! - 1) === Math.sign(observed - 1));
    if (firstMove >= 0 && Math.abs(observed - 1) >= NOISE_BAND) {
      const prev = firstMove > 0 ? heads[firstMove - 1]!.observedAt : policy.effective;
      tChange = Math.max(tChange, (at(prev) + at(heads[firstMove]!.observedAt)) / 2);
    }
    for (const h of heads.slice(-2)) headIds.push(cite({ kind: 'headcount', signalId: h.id, source: h.source, observedAt: h.observedAt, quote: `${h.value} people on the team page`, note: `Declared ${declaredHeads} employees${endorsedAt ? ' (endorsed)' : ''}.` }));
  }
  const fieldPayroll = fieldClasses.reduce((s, c) => s + (base.get(c) ?? 0), 0) - (officerClass !== '8810' ? officerPayroll : 0);
  const headsToField = declaredHeads / Math.max(1, fieldHeads);
  const growthPayroll = (r: number) => fieldPayroll * (r - 1) * headsToField * (1 - tChange);

  // Field job posts are an early hint of growth before the team page moves.
  const fieldPosts = signals.filter((m) => m.signal.kind === 'job_posting' && (!endorsedAt || m.signal.observedAt > endorsedAt) && m.reading?.codes.some((c) => fieldClasses.includes(c.classCode) && c.confidence >= 0.5));
  let postBoost = 0;
  if (!paygoLines && fieldPosts.length && Math.abs(rho - 1) < NOISE_BAND) {
    postBoost = Math.min(0.1, 0.03 * fieldPosts.length) * (1 - T);
    for (const p of fieldPosts.slice(0, 2)) headIds.push(cite(quoteEvidence(p, `Hiring for work already on the policy (${p.reading!.codes[0]!.classCode}).`)));
  }

  // 5. Operations seen in text: new operations vs misclassification.
  const websites = signals.filter((m) => m.signal.kind === 'website_change').sort((a, b) => a.signal.observedAt.localeCompare(b.signal.observedAt));
  const atBinding = new Set((websites[0]?.reading?.codes ?? []).filter((c) => c.confidence >= 0.5).map((c) => c.classCode));
  const opsSignals = signals.filter((m) => m.reading && m.signal.kind !== 'payroll_report' && m.signal.kind !== 'headcount');
  const reportedClasses = new Set(paygoLines ? [...paygoLines.keys()] : []);

  const newOps = new Map<string, MatchedSignal[]>();
  for (const m of opsSignals) {
    if (m === websites[0]) continue;
    for (const c of m.reading!.codes) {
      if (c.confidence < 0.5 || isClericalOrSales(c.classCode) || policyClasses.has(c.classCode) || atBinding.has(c.classCode) || c.classCode === submission.classification.wcCode || reportedClasses.has(c.classCode)) continue;
      newOps.set(c.classCode, [...(newOps.get(c.classCode) ?? []), m]);
    }
  }
  type NewOp = { code: string; p: number; t1: number; ids: string[] };
  const ops: NewOp[] = [...newOps].map(([code, items]) => {
    const conf = items.map((m) => m.reading!.codes.find((c) => c.classCode === code)!.confidence);
    const p = Math.min(0.97, 1 - conf.reduce((acc, c) => acc * (1 - 0.6 * c), 1));
    const t1 = Math.min(...items.map((m) => at(m.signal.observedAt)));
    const ids = items.slice(0, 4).map((m) => cite(quoteEvidence(m, `Work in ${code} (${CLASSES[code]!.title}), which the policy does not carry.`)));
    return { code, p, t1, ids };
  });

  // Misclassification: Classification's code at submission, plus evidence of that work.
  const wc = submission.classification.wcCode;
  const q = submission.classification.confidence;
  const officePayroll = officeClasses.reduce((s, c) => s + (base.get(c) ?? 0), 0) - (officerClass === '8810' ? officerPayroll : 0);
  const totalDeclared = sumMap(base);
  let pMis = 0;
  const misIds: string[] = [];
  if (!isClericalOrSales(wc) && (!policyClasses.has(wc) || officePayroll / Math.max(1, totalDeclared) >= 0.5) && officePayroll > 0) {
    const support = opsSignals.filter((m) => m.reading!.codes.some((c) => c.classCode === wc && c.confidence >= 0.5));
    pMis = q >= 0.8 ? (support.length ? Math.min(0.95, 0.6 + 0.15 * support.length) : 0.45) : support.length >= 2 ? 0.5 : 0;
    if (pMis > 0) {
      misIds.push(cite({ kind: 'classification', source: `submission:${submission.id}#classification`, observedAt: submission.receivedAt, quote: submission.classification.reasoning, note: `Classification assigned ${wc} (${CLASSES[wc]?.title}) at ${q.toFixed(2)} confidence; the application put ${fmtPct(officePayroll / totalDeclared)} of payroll in clerical/sales.` }));
      for (const m of support.slice(0, 3)) misIds.push(cite(quoteEvidence(m, `Describes ${wc} work.`)));
    }
  }

  // 6. Subcontractors named on permits with no certificate on file.
  const cois = new Set(signals.filter((m) => m.signal.kind === 'coi_on_file').map((m) => String(m.signal.data?.subcontractor ?? '')));
  type Sub = { name: string; value: number; p: number; id: string; workClass: string };
  const subs: Sub[] = [];
  for (const m of signals) {
    if (m.signal.kind !== 'permit') continue;
    for (const name of (m.signal.data?.subcontractors ?? []) as string[]) {
      if (cois.has(name) || subs.some((s) => s.name === name)) continue;
      const age = daysBetween(m.signal.observedAt, asOf < policy.expiry ? asOf : policy.expiry);
      const p = asOf >= policy.expiry ? 0.9 : Math.min(0.9, 0.55 + 0.5 * (age / 180));
      const workClass = m.reading?.codes.find((c) => !isClericalOrSales(c.classCode))?.classCode ?? governing;
      subs.push({ name, value: m.signal.value ?? 0, p, workClass, id: cite(quoteEvidence(m, `${name} has no certificate of insurance on file as of ${asOf}; payments to it would count as payroll.`)) });
    }
  }

  // --- Monte Carlo ---
  const start = paygoLines ?? base;
  const r = rng(hash32(`${policy.id}|${asOf}`));
  const samples: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const lines: Lines = new Map();
    // What hasn't been observed yet can still move: uncertainty shrinks as the term passes.
    const noise = paygoLines ? r.normal(1, paygoSd) : Math.exp(r.normal(0, 0.035 + 0.12 * (1 - T)));
    for (const [c, v] of start) lines.set(c, v * noise);
    let growthLeft = paygoLines ? 0 : growthPayroll(r.normal(rho, rhoSd)) + fieldPayroll * postBoost * r.between(0, 2);
    for (const op of ops) {
      if (!r.chance(op.p)) continue;
      const crew = Math.max(fieldPayroll * r.between(0.2, 0.5) * (1 - op.t1), growthLeft > 0 ? growthLeft : 0);
      add(lines, op.code, crew);
      if (growthLeft > 0) growthLeft = 0; // the new hires are this crew
    }
    if (growthLeft) add(lines, governing, growthLeft);
    if (pMis && r.chance(pMis)) {
      const moved = officePayroll * r.between(0.6, 0.95);
      let left = moved;
      for (const c of officeClasses) {
        const take = Math.min(left, (lines.get(c) ?? 0) - (c === officerClass ? officerPayroll : 0));
        if (take <= 0) continue;
        lines.set(c, (lines.get(c) ?? 0) - take);
        left -= take;
      }
      add(lines, wc, moved - left);
    }
    for (const s of subs) if (r.chance(s.p)) add(lines, s.workClass, s.value * r.between(0.28, 0.42));
    samples.push(premiumOf(lines, policy.emr));
  }
  samples.sort((a, b) => a - b);
  const q_ = (p: number) => Math.round(samples[Math.min(samples.length - 1, Math.floor(p * samples.length))]!);
  const mean = Math.round(samples.reduce((s, x) => s + x, 0) / samples.length);
  const material = Math.max(500, Math.round(0.1 * estimatePremium));
  const pAdditional = samples.filter((x) => x - estimatePremium > material).length / samples.length;
  const pReturn = samples.filter((x) => estimatePremium - x > material).length / samples.length;
  const expectedAbsVariance = Math.round(samples.reduce((s, x) => s + Math.abs(x - estimatePremium), 0) / samples.length);

  // --- expected effect per module, in the same order as the simulation ---
  if (!paygoLines && (Math.abs(rho - 1) >= 0.01 || postBoost > 0)) {
    const g = growthPayroll(rho) + fieldPayroll * postBoost;
    const reassigned = ops.reduce((s, o) => s + o.p, 0) > 0 && g > 0 ? g * Math.min(1, Math.max(...ops.map((o) => o.p))) : 0;
    const delta = premiumOf(new Map([[governing, g - reassigned]]), policy.emr);
    if (Math.abs(delta) >= 1) components.push({ key: 'growth', driver: g >= 0 ? 'under_declaration' : 'return_premium', label: g >= 0 ? 'Headcount above what was declared' : 'Headcount below what was declared', expectedDelta: delta, probability: 1, evidence: headIds });
  }
  for (const op of ops) {
    const g = Math.max(0, growthPayroll(rho));
    const crew = Math.max(fieldPayroll * 0.35 * (1 - op.t1), g);
    components.push({ key: `new_ops_${op.code}`, driver: 'new_operations', label: `New operation: ${CLASSES[op.code]!.title}`, expectedDelta: op.p * premiumOf(new Map([[op.code, crew]]), policy.emr) - (g > 0 ? op.p * premiumOf(new Map([[governing, g]]), policy.emr) : 0), probability: op.p, evidence: op.ids });
  }
  if (pMis) {
    const moved = officePayroll * 0.775;
    const delta = pMis * (premiumOf(new Map([[wc, moved]]), policy.emr) - premiumOf(new Map([[officeClasses[0] ?? '8810', moved]]), policy.emr));
    components.push({ key: 'misclassification', driver: 'misclassification', label: `Clerical/sales payroll likely ${wc} (${CLASSES[wc]?.title})`, expectedDelta: delta, probability: pMis, evidence: misIds });
  }
  for (const s of subs) components.push({ key: `sub_${s.name}`, driver: 'uninsured_subcontractors', label: `Uninsured subcontractor: ${s.name}`, expectedDelta: s.p * premiumOf(new Map([[s.workClass, s.value * 0.35]]), policy.emr), probability: s.p, evidence: [s.id] });
  for (const c of components) c.expectedDelta = Math.round(c.expectedDelta);

  let driver: Driver = 'none';
  if (pAdditional >= 0.6) {
    const top = components.filter((c) => c.expectedDelta > 0 && c.driver !== 'none').sort((a, b) => b.expectedDelta - a.expectedDelta)[0];
    driver = top?.driver ?? 'under_declaration';
  } else if (pReturn >= 0.6) driver = 'return_premium';

  // Expected payroll by class: the starting lines plus each module's probability-weighted effect.
  const expectedByClass: Lines = new Map(start);
  const g = paygoLines ? 0 : growthPayroll(rho) + fieldPayroll * postBoost;
  const opP = ops.length ? Math.max(...ops.map((o) => o.p)) : 0;
  add(expectedByClass, governing, g > 0 ? g * (1 - opP) : g);
  for (const op of ops) add(expectedByClass, op.code, op.p * Math.max(fieldPayroll * 0.35 * (1 - op.t1), Math.max(0, g)));
  if (pMis) {
    const moved = officePayroll * 0.775 * pMis;
    add(expectedByClass, wc, moved);
    add(expectedByClass, officeClasses[0] ?? '8810', -moved);
  }
  for (const s of subs) add(expectedByClass, s.workClass, s.p * s.value * 0.35);
  const byClass = [...new Set([...base.keys(), ...start.keys(), ...ops.map((o) => o.code), ...(pMis ? [wc] : [])])].map((code) => ({ classCode: code, estimate: Math.round(toMap(estimate).get(code) ?? 0), expected: Math.round(expectedByClass.get(code) ?? 0) }));

  let audit: Nowcast['audit'] = null;
  if (ctx.audit && ctx.audit.completedAt <= asOf) {
    const rated = rateAudit(ctx.audit, policy.emr);
    audit = { premium: rated.premium, variance: rated.premium - estimatePremium, notes: rated.notes.length };
  }

  return {
    policyId: policy.id,
    asOf,
    status: audit ? 'audited' : asOf >= policy.expiry ? 'awaiting_audit' : 'in_term',
    termElapsed: Math.round(T * 100) / 100,
    estimatePremium,
    depositPremium: policy.depositPremium,
    p10: q_(0.1),
    p50: q_(0.5),
    p90: q_(0.9),
    mean,
    pAdditional: round2(pAdditional),
    pReturn: round2(pReturn),
    expectedAbsVariance,
    material,
    driver,
    components: components.filter((c) => c.expectedDelta !== 0).sort((a, b) => Math.abs(b.expectedDelta) - Math.abs(a.expectedDelta)),
    evidence,
    byClass,
    naivePaygoPremium,
    audit,
  };
}

function quoteEvidence(m: MatchedSignal, note: string): Omit<Evidence, 'id'> {
  const quote = m.reading?.codes[0]?.quote ?? m.signal.text ?? '';
  return { kind: m.signal.kind, signalId: m.signal.id, source: m.signal.source, observedAt: m.signal.observedAt, quote, note };
}

function premiumOf(lines: Lines, emr: number): number {
  let p = 0;
  for (const [code, payroll] of lines) p += (payroll / 100) * (CLASSES[code]?.rate ?? 0) * emr;
  return p;
}

function toMap(lines: RatingLine[]): Lines {
  const m: Lines = new Map();
  for (const l of lines) add(m, l.classCode, l.payroll);
  return m;
}

function add(m: Lines, k: string, v: number): void {
  m.set(k, (m.get(k) ?? 0) + v);
}

function sumMap(m: Lines): number {
  let s = 0;
  for (const v of m.values()) s += v;
  return s;
}

function sumLines(lines: RatingLine[]): number {
  return lines.reduce((s, l) => s + l.payroll, 0);
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtPct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
