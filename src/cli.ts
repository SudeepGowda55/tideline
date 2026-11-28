import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { generateBook, type Book } from './data/generate.ts';
import { classTitle, rateAudit } from './domain/rules.ts';
import { evaluate, monthsBetween } from './eval/metrics.ts';
import { explain, templateExplanation } from './engine/explain.ts';
import { modelName, provider, saveCache, usage } from './engine/llm.ts';
import { addDays } from './lib/dates.ts';
import { Engine } from './pipeline/engine.ts';

/**
 *   node src/cli.ts generate   write data/book.json + data/truth.json
 *   node src/cli.ts build      run the pipeline, write web/public/data/* and data/metrics.json
 *   node src/cli.ts eval       print the evaluation
 *
 * LLM_PROVIDER picks the model (groq | mistral | openai | none). With none, cached answers
 * from the last run are replayed, so a build without keys reproduces the published one.
 */

const DATA = new URL('../data/', import.meta.url);
const WEB = new URL('../web/public/data/', import.meta.url);
loadEnv();

const cmd = process.argv[2] ?? 'build';
if (cmd === 'generate') generate();
else if (cmd === 'build') await build();
else if (cmd === 'eval') await printEval();
else if (cmd === 'heldout') await heldout();
else {
  console.error(`unknown command ${cmd}`);
  process.exit(1);
}

function generate(): Book {
  const book = generateBook();
  mkdirSync(DATA, { recursive: true });
  writeFileSync(new URL('book.json', DATA), JSON.stringify({ events: book.events, asOfMonths: book.asOfMonths }));
  writeFileSync(new URL('truth.json', DATA), JSON.stringify(book.truth, null, 1));
  console.log(`book: ${book.events.length} events, ${Object.keys(book.truth.policies).length} policies, ${Object.keys(book.truth.signals).length} signals`);
  return book;
}

function loadBook(): Book {
  if (!existsSync(new URL('book.json', DATA))) return generate();
  const b = JSON.parse(readFileSync(new URL('book.json', DATA), 'utf8')) as Pick<Book, 'events' | 'asOfMonths'>;
  return { ...b, truth: JSON.parse(readFileSync(new URL('truth.json', DATA), 'utf8')) };
}

async function engineFor(book: Book): Promise<Engine> {
  const engine = new Engine();
  const useLlm = provider() !== 'none' || process.env.LLM_REPLAY !== '0';
  await engine.ingest(book.events, useLlm);
  return engine;
}

async function printEval(): Promise<void> {
  const book = loadBook();
  const engine = await engineFor(book);
  console.log(JSON.stringify(evaluate(engine, book.truth), null, 2));
  saveCache();
}

/**
 * The published book (seed 20251) is also the one the engine was tuned against, so its numbers
 * are optimistic. This scores ten seeds the engine was never tuned on, keyword reader only,
 * and reports mean and range. Nothing is re-tuned after reading these.
 */
async function heldout(): Promise<void> {
  const seeds = [11, 202, 3033, 40404, 5050, 66, 777, 8888, 91, 1234];
  const runs: Record<string, number>[] = [];
  for (const seed of seeds) {
    const b = generateBook(seed);
    const e = new Engine();
    await e.ingest(b.events, false);
    const m = evaluate(e, b.truth);
    const at = (k: number) => m.checkpoints.find((c) => c.months === k)!;
    runs.push({ seed, matchingPrecision: m.matching.precision, readingRecall: m.reading.recall, driverCorrect6: at(6).driverCorrect, driverCorrect9: at(9).driverCorrect, driverCorrect12: at(12).driverCorrect, alertPrecision12: at(12).alertPrecision, alertRecall12: at(12).alertRecall, errorForecast12: at(12).errorForecastPct, errorEstimate12: at(12).errorEstimatePct, rangeCovers12: at(12).rangeCoversAudit, inTermCaught: m.lead.caughtBeforeExpiry, inTermShould: m.lead.shouldAlert, medianLeadDays: m.lead.medianDaysBeforeAudit, auditSelectionForecast: m.auditSelection.capturedByForecast, auditSelectionSize: m.auditSelection.capturedByPremiumSize, overtimeNaive: m.overtime.naiveFalseAlarms, overtimeTideline: m.overtime.tidelineFalseAlarms });
  }
  const keys = Object.keys(runs[0]!).filter((k) => k !== 'seed');
  const summary = Object.fromEntries(keys.map((k) => {
    const v = runs.map((r) => r[k]!);
    return [k, { mean: Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 1000) / 1000, min: Math.min(...v), max: Math.max(...v) }];
  }));
  const out = { note: 'Ten synthetic books the engine was not tuned on; keyword reader; 48 policies each. The generator and the engine share an author, so this measures the method, not real-world accuracy.', seeds, policiesPerBook: 48, summary, runs };
  writeFileSync(new URL('heldout.json', DATA), JSON.stringify(out, null, 1));
  mkdirSync(WEB, { recursive: true });
  writeFileSync(new URL('heldout.json', WEB), JSON.stringify(out));
  console.log(JSON.stringify(summary, null, 1));
}

async function build(): Promise<void> {
  const book = loadBook();
  const t0 = Date.now();
  const engine = await engineFor(book);
  const policies = engine.policies();
  const months = monthsBetween(policies);
  mkdirSync(new URL('policies/', WEB), { recursive: true });

  // Book over time.
  const perMonth = months.map((m) => {
    const b = engine.book(m);
    return {
      asOf: m,
      inForce: b.inForce,
      audited: b.audited,
      estimatePremium: b.estimatePremium,
      forecastPremium: b.forecastPremium,
      expectedAdditional: b.expectedAdditional,
      expectedReturn: b.expectedReturn,
      alerts: b.alerts.map((a) => ({ policyId: a.policyId, insured: a.insured, broker: a.broker, driver: a.driver, estimate: a.estimatePremium, p10: a.p10, p50: a.p50, p90: a.p90, pAdditional: a.pAdditional, pReturn: a.pReturn })),
      queue: b.queue.slice(0, 12),
      rules: b.feedback.rules,
      bookRate: b.feedback.bookRate,
    };
  });

  // Each policy: its forecast every month, the evidence, the explanation, the audit.
  const ctx = engine.contexts();
  const index = [];
  for (const p of policies) {
    const c = ctx.get(p.id)!;
    const end = c.audit ? addDays(c.audit.completedAt, 31) : months.at(-1)!;
    const series = months.filter((m) => m >= p.effective.slice(0, 7) + '-01' && m <= end).map((m) => {
      const n = engine.nowcast(p.id, m < p.effective ? p.effective : m)!;
      return { asOf: m, status: n.status, estimate: n.estimatePremium, p10: n.p10, p50: n.p50, p90: n.p90, pAdditional: n.pAdditional, pReturn: n.pReturn, driver: n.driver, components: n.components.slice(0, 4).map((x) => ({ label: x.label, driver: x.driver, delta: x.expectedDelta, p: x.probability })) };
    });
    const last = engine.nowcast(p.id, addDays(p.expiry, -1))!;
    const firstAlert = series.find((s) => s.driver !== 'none' && s.status === 'in_term') ?? null;
    const explanation = last.driver !== 'none' ? await explain(p, last) : templateExplanation(p, last);
    const rated = c.audit ? rateAudit(c.audit, p.emr) : null;
    const detail = {
      policy: { id: p.id, insured: p.insured, broker: p.broker, effective: p.effective, expiry: p.expiry, emr: p.emr, paygo: p.paygo, estimated: p.estimated.map((l) => ({ ...l, title: classTitle(l.classCode) })), depositPremium: p.depositPremium },
      submission: { id: c.submission.id, operations: c.submission.operations, gia: c.submission.gia, classification: { ...c.submission.classification, title: classTitle(c.submission.classification.wcCode) }, usesSubcontractors: c.submission.usesSubcontractors, officers: c.submission.officers.length },
      series,
      finalForecast: { asOf: last.asOf, p10: last.p10, p50: last.p50, p90: last.p90, estimate: last.estimatePremium, driver: last.driver, pAdditional: last.pAdditional, pReturn: last.pReturn, components: last.components, byClass: last.byClass.map((b) => ({ ...b, title: classTitle(b.classCode) })) },
      evidence: last.evidence,
      explanation,
      firstAlert: firstAlert ? { asOf: firstAlert.asOf, driver: firstAlert.driver } : null,
      audit: c.audit && rated ? { id: c.audit.id, completedAt: c.audit.completedAt, premium: rated.premium, variance: rated.premium - last.estimatePremium, rawPayroll: rated.rawPayroll, ratedPayroll: rated.ratedPayroll, lines: rated.lines.map((l) => ({ ...l, title: classTitle(l.classCode) })), notes: rated.notes, employees: c.audit.employees.length, form941Wages: c.audit.form941Wages } : null,
      signals: c.signals.length,
    };
    writeFileSync(new URL(`policies/${p.id}.json`, WEB), JSON.stringify(detail));
    index.push({ id: p.id, insured: p.insured.name, city: p.insured.city, state: p.insured.state, broker: p.broker, effective: p.effective, expiry: p.expiry, paygo: p.paygo, governing: p.estimated.slice().sort((a, b) => b.payroll - a.payroll)[0]!.classCode, deposit: p.depositPremium, firstAlert: detail.firstAlert, finalDriver: last.driver, auditVariance: detail.audit?.variance ?? null });
  }

  // The homepage scene follows one real policy from the book.
  const storyId = process.env.STORY_POLICY ?? 'POL-1033';
  const sc = ctx.get(storyId)!;
  const storyMonths = months.filter((m) => m >= sc.policy.effective.slice(0, 7) + '-01' && m <= sc.policy.expiry);
  const storySeries = storyMonths.map((m) => {
    const n = engine.nowcast(storyId, m < sc.policy.effective ? sc.policy.effective : m)!;
    return { asOf: m, p10: n.p10, p50: n.p50, p90: n.p90, driver: n.driver, pAdditional: n.pAdditional, top: n.components[0]?.label ?? null };
  });
  const monthIndex = (iso: string) => Math.max(0, storyMonths.findIndex((m, i) => iso >= m && (i === storyMonths.length - 1 || iso < storyMonths[i + 1]!)));
  const storyEnd = engine.nowcast(storyId, addDays(sc.policy.expiry, -1))!;
  const storySignals = sc.signals
    .filter((m) => m.signal.observedAt >= sc.policy.effective && m.signal.observedAt < sc.policy.expiry && ['job_posting', 'permit', 'website_change', 'headcount'].includes(m.signal.kind))
    .map((m) => ({ id: m.signal.id, kind: m.signal.kind, observedAt: m.signal.observedAt, month: monthIndex(m.signal.observedAt), label: m.signal.kind === 'headcount' ? `${m.signal.value} on the team page` : (m.reading?.codes[0]?.quote ?? m.signal.text ?? '').slice(0, 64), code: m.reading?.codes[0]?.classCode ?? null }))
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  const story = {
    policyId: storyId,
    insured: sc.policy.insured.name,
    city: `${sc.policy.insured.city}, ${sc.policy.insured.state}`,
    effective: sc.policy.effective,
    expiry: sc.policy.expiry,
    estimate: storyEnd.estimatePremium,
    series: storySeries,
    signals: storySignals,
    audit: sc.audit ? rateAudit(sc.audit, sc.policy.emr).premium : null,
    auditAt: sc.audit?.completedAt ?? null,
    auditMonth: storyMonths.length - 1,
    firstAlert: storySeries.find((s) => s.driver !== 'none')?.asOf ?? null,
    paintLine: 'WHAT THEY DECLARED',
    explanation: (await explain(sc.policy, storyEnd)),
    evidence: storyEnd.evidence,
    components: storyEnd.components,
  };
  writeFileSync(new URL('story.json', WEB), JSON.stringify(story));

  const metrics = evaluate(engine, book.truth);
  const final = engine.book(months.at(-1)!);
  const meta = { generatedAt: new Date().toISOString().slice(0, 10), llm: { provider: provider() === 'none' && usage.replayedFrom ? usage.replayedFrom.split(':')[0]! : provider(), model: provider() === 'none' && usage.replayedFrom ? usage.replayedFrom.split(':').slice(1).join(':') : modelName(), replayed: provider() === 'none', calls: usage.calls, cached: usage.cached, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, buildMs: Date.now() - t0 };
  writeFileSync(new URL('book.json', WEB), JSON.stringify({ meta, months, perMonth, policies: index }));
  writeFileSync(new URL('metrics.json', WEB), JSON.stringify({ meta, ...metrics }, null, 1));
  writeFileSync(new URL('truth.json', WEB), JSON.stringify(Object.fromEntries(Object.entries(book.truth.policies).map(([id, t]) => [id, { scenario: t.scenario, expectedDriver: t.expectedDriver, auditPremium: t.auditPremium }]))));
  writeFileSync(new URL('guidelines.csv', WEB), final.feedback.csv);
  writeFileSync(new URL('metrics.json', DATA), JSON.stringify({ meta, ...metrics }, null, 1));
  saveCache();
  console.log(`built ${policies.length} policies x ${months.length} months in ${meta.buildMs} ms; LLM ${meta.llm.provider}/${meta.llm.model}: ${usage.calls} calls, ${usage.cached} cached, ${usage.inputTokens} in / ${usage.outputTokens} out tokens`);
  console.log(JSON.stringify(metrics.checkpoints), JSON.stringify(metrics.lead), JSON.stringify(metrics.auditSelection));
}

function loadEnv(): void {
  const f = new URL('../.env', import.meta.url);
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
}
