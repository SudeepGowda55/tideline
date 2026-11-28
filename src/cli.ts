import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { generateBook, type Book } from './data/generate.ts';
import { evaluate, monthsBetween } from './eval/metrics.ts';
import { modelName, provider, saveCache, usage } from './engine/llm.ts';
import { Engine } from './pipeline/engine.ts';

/**
 *   node src/cli.ts generate   write data/book.json + data/truth.json
 *   node src/cli.ts build      evaluate, write the offline reports (metrics, truth, guidelines)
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

/**
 * Offline reports only: the evaluation against the planted truth, the truth labels and the
 * learned guidelines. The site gets every forecast, note and reading from the live API.
 */
async function build(): Promise<void> {
  const book = loadBook();
  const t0 = Date.now();
  const engine = await engineFor(book);
  const months = monthsBetween(engine.policies());
  mkdirSync(WEB, { recursive: true });
  const metrics = evaluate(engine, book.truth);
  const final = engine.book(months.at(-1)!);
  const meta = { generatedAt: new Date().toISOString().slice(0, 10), llm: { provider: provider() === 'none' && usage.replayedFrom ? usage.replayedFrom.split(':')[0]! : provider(), model: provider() === 'none' && usage.replayedFrom ? usage.replayedFrom.split(':').slice(1).join(':') : modelName(), replayed: provider() === 'none', calls: usage.calls, cached: usage.cached, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, buildMs: Date.now() - t0 };
  writeFileSync(new URL('metrics.json', WEB), JSON.stringify({ meta, ...metrics }, null, 1));
  writeFileSync(new URL('truth.json', WEB), JSON.stringify(Object.fromEntries(Object.entries(book.truth.policies).map(([id, t]) => [id, { scenario: t.scenario, expectedDriver: t.expectedDriver, auditPremium: t.auditPremium }]))));
  writeFileSync(new URL('guidelines.csv', WEB), final.feedback.csv);
  writeFileSync(new URL('metrics.json', DATA), JSON.stringify({ meta, ...metrics }, null, 1));
  saveCache();
  console.log(`evaluated ${engine.policies().length} policies in ${meta.buildMs} ms; LLM ${meta.llm.provider}/${meta.llm.model}: ${usage.calls} calls, ${usage.cached} cached`);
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
