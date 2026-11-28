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

  const metrics = evaluate(engine, book.truth);
  const final = engine.book(months.at(-1)!);
  const meta = { generatedAt: new Date().toISOString().slice(0, 10), llm: { provider: provider(), model: modelName(), calls: usage.calls, cached: usage.cached, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, buildMs: Date.now() - t0 };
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
