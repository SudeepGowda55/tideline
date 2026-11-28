import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateBook } from '../src/data/generate.ts';
import { classifyLexicon, locate } from '../src/engine/classify.ts';
import { learnRules, rulesToCsv, wilsonLower, type AuditOutcome } from '../src/engine/feedback.ts';
import { evaluate } from '../src/eval/metrics.ts';
import { addDays } from '../src/lib/dates.ts';
import { runReader, runResolver } from '../src/pipeline/consumers.ts';
import { Engine } from '../src/pipeline/engine.ts';
import { Store } from '../src/pipeline/store.ts';

process.env.LLM_PROVIDER = 'none';
process.env.LLM_REPLAY = '0';

test('keyword reader finds roofing and quotes the source', () => {
  const r = classifyLexicon('Residential reroof, full tear-off at 12 Elm St, Atlanta.');
  assert.equal(r.codes[0]?.classCode, '5551');
  assert.ok('Residential reroof, full tear-off at 12 Elm St, Atlanta.'.includes(r.codes[0]!.quote));
});

test('a model quote must be in the source text', () => {
  const text = 'You will spend the day up top in summer heat; fall-protection training on day one.';
  assert.equal(locate(text, 'SPEND THE DAY UP TOP in summer heat.'), 'spend the day up top in summer heat');
  assert.equal(locate(text, 'experienced roofers wanted'), null);
});

test('appending the same events twice is a no-op, and replay rebuilds identical tables', async () => {
  const book = generateBook();
  const a = new Store();
  assert.equal(a.append(book.events), book.events.length);
  assert.equal(a.append(book.events), 0);
  runResolver(a);
  await runReader(a, false);
  // Consumers run again over nothing new.
  assert.equal(runResolver(a).processed, 0);

  const b = new Store();
  b.append([...book.events].reverse()); // arrival order doesn't matter
  runResolver(b);
  await runReader(b, false);
  assert.deepEqual([...b.matches()].sort(), [...a.matches()].sort());
  assert.deepEqual([...b.readings()].sort(), [...a.readings()].sort());
});

test('a late signal (dated before the cursor) is still processed, and early signals re-match once bound', async () => {
  const book = generateBook();
  const s = new Store();
  const bound = book.events.find((e) => e.type === 'policy_bound')!;
  const later = book.events.filter((e) => e.type === 'signal' && book.truth.signals[e.payload.id] === (bound.payload as { id: string }).id);
  // Signals first, policy after: unmatched at first, then matched when the policy arrives.
  s.append(later.slice(0, 3));
  runResolver(s);
  assert.ok([...s.matches().values()].every((m) => m.status !== 'matched'));
  s.append([bound]);
  runResolver(s);
  assert.ok([...s.matches().values()].every((m) => m.status === 'matched'));
  // Now something dated earlier than everything processed so far.
  const late = later.at(-1)!;
  s.append([{ ...late, id: 'evt_late', ts: '2024-01-01', payload: { ...(late.payload as object), id: 'late' } } as typeof late]);
  runResolver(s);
  assert.equal(s.matches().get('late')?.status, 'matched');
});

test('Wilson lower bound: three of three is not proof', () => {
  assert.ok(wilsonLower(3, 3) < 0.5);
  assert.ok(wilsonLower(30, 30) > 0.85);
  assert.equal(wilsonLower(0, 0), 0);
});

test('a segment needs support before it becomes a rule, and CSV escapes quotes', () => {
  const o = (broker: string, additional: boolean): AuditOutcome => ({ policyId: 'x', broker, family: 'contractor', completedAt: '2026-01-01', estimatePremium: 100, auditPremium: additional ? 150 : 100, variance: additional ? 50 : 0, additional, findings: [additional ? 'payroll_growth' : 'in_line'], classificationDisagreed: false, declaredNoSubs: false });
  const few = learnRules([o('Risky "Co"', true), o('Risky "Co"', true), o('Other', false), o('Other', false), o('Other', false), o('Other', false)]);
  assert.equal(few.rules.length, 0);
  const many = learnRules([...Array(8)].map(() => o('Risky "Co"', true)).concat([...Array(12)].map(() => o('Other', false))));
  assert.equal(many.rules[0]?.condition, 'broker == "Risky "Co""');
  assert.ok(rulesToCsv(many.rules, '2026-01-01').includes('"broker == ""Risky ""Co"""""'));
});

test('end to end on the synthetic book (keyword reader, no network)', async () => {
  const book = generateBook();
  const engine = new Engine();
  await engine.ingest(book.events, false);
  const m = evaluate(engine, book.truth);
  const atExpiry = m.checkpoints.find((c) => c.months === 12)!;
  assert.ok(m.matching.precision >= 0.98, `matching precision ${m.matching.precision}`);
  assert.ok(atExpiry.alertPrecision >= 0.9, `alert precision ${atExpiry.alertPrecision}`);
  assert.ok(atExpiry.errorForecastPct < atExpiry.errorEstimatePct / 2, 'forecast should beat the estimate by 2x at expiry');
  assert.ok(m.auditSelection.capturedByForecast > m.auditSelection.capturedByPremiumSize);
  assert.equal(m.overtime.tidelineFalseAlarms, 0);

  // Every alert cites evidence that exists.
  const p = engine.policies()[0]!;
  const n = engine.nowcast(p.id, addDays(p.expiry, -1))!;
  const ids = new Set(n.evidence.map((e) => e.id));
  for (const c of n.components) for (const e of c.evidence) assert.ok(ids.has(e), `${e} missing`);
});
