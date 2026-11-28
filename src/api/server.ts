import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CLASSES } from '../domain/classes.ts';
import { classTitle, rateAudit } from '../domain/rules.ts';
import type { Policy } from '../domain/types.ts';
import { classifyBatch, classifyLexicon } from '../engine/classify.ts';
import { explain, templateExplanation } from '../engine/explain.ts';
import { lastCall, provider } from '../engine/llm.ts';
import type { Engine } from '../pipeline/engine.ts';
import { addDays, addMonths } from '../lib/dates.ts';
import { asOfParam, BadRequest, ingestSignal, loadEngine } from '../runtime.ts';

/**
 * REST API over the engine. Read endpoints take ?asOf=YYYY-MM-DD (default 2025-10-01) and
 * answer as the book stood that day. Everything is computed on request.
 *
 *   GET  /health
 *   GET  /v1/book?asOf=                    book totals, alerts, audit queue, learned rules
 *   GET  /v1/policies?asOf=                every policy's forecast, compact
 *   GET  /v1/policies/:id/nowcast?asOf=    one forecast with components and evidence
 *   GET  /v1/policies/:id/detail           forecast series through the term, evidence, audit
 *   GET  /v1/policies/:id/explain?asOf=    the note for an underwriter (model call)
 *   GET  /v1/story                         the homepage policy, month by month
 *   GET  /v1/insureds                      the insured parties (for the in-browser matcher)
 *   GET  /v1/audit-queue?asOf=             which audits to send a field auditor to
 *   GET  /v1/guidelines?asOf=              learned rules (JSON); .csv for CSV
 *   POST /v1/classify                      read the class of work in a text (model call)
 *   POST /v1/signals                       ingest one signal (model call), then re-forecast
 *
 * Model calls are rate limited per client address. A posted signal is applied to a fresh copy
 * of the book, so one visitor's test never changes what the next visitor sees.
 */

export type HandlerOptions = { freshEngine?: () => Promise<Engine>; llmPerWindow?: number; windowMs?: number };

const STORY_POLICY = 'POL-1033';

export function handler(engine: Engine, opts: HandlerOptions = {}) {
  const hits = new Map<string, number[]>();
  const LIMIT = opts.llmPerWindow ?? 20;
  const WINDOW = opts.windowMs ?? 10 * 60_000;
  const allowModel = (req: IncomingMessage) => {
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'local').split(',')[0]!.trim();
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW);
    if (recent.length >= LIMIT) return false;
    recent.push(now);
    hits.set(ip, recent);
    return true;
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      res.end(type === 'application/json' ? JSON.stringify(body) : String(body));
    };
    try {
      const path = url.pathname.replace(/^\/api(?=\/)/, '').replace(/\/+$/, '') || '/';
      const asOf = () => asOfParam(url.searchParams.get('asOf'));
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET, POST' }); return res.end(); }
      if (req.method === 'GET' && path === '/health') return send(200, { ok: true, policies: engine.policies().length, events: engine.store.count('events'), model: provider() === 'none' ? null : true });
      if (req.method === 'GET' && path === '/v1/book') {
        const b = engine.book(asOf());
        return send(200, { ...b, feedback: { rules: b.feedback.rules, bookRate: b.feedback.bookRate, audited: b.feedback.audited } });
      }
      if (req.method === 'GET' && path === '/v1/policies') {
        const at = asOf();
        return send(200, engine.policies().flatMap((p) => {
          const n = engine.nowcast(p.id, at);
          if (!n) return [];
          const last = engine.nowcast(p.id, addDays(p.expiry, -1))!;
          return [{ policyId: p.id, insured: p.insured.name, city: p.insured.city, state: p.insured.state, broker: p.broker, governing: governing(p), paygo: p.paygo, status: n.status, estimate: n.estimatePremium, p10: n.p10, p50: n.p50, p90: n.p90, driver: n.driver, pAdditional: n.pAdditional, pReturn: n.pReturn, audit: n.audit, finalDriver: last.driver, finalP50: last.p50 }];
        }));
      }
      const m = path.match(/^\/v1\/policies\/([A-Za-z0-9-]+)\/(nowcast|explain|detail)$/);
      if (req.method === 'GET' && m) {
        const policy = engine.policies().find((p) => p.id === m[1]);
        if (!policy) return send(404, { error: 'unknown policy' });
        if (m[2] === 'detail') return send(200, detail(engine, policy));
        const n = engine.nowcast(policy.id, asOf());
        if (!n) return send(404, { error: 'not yet in force on that date' });
        if (m[2] === 'nowcast') return send(200, n);
        if (!allowModel(req)) return send(429, { error: 'Too many model calls from your address; try again in a few minutes.', fallback: templateExplanation(policy, n) });
        return send(200, await explain(policy, n));
      }
      if (req.method === 'GET' && path === '/v1/story') return send(200, story(engine));
      if (req.method === 'GET' && path === '/v1/insureds') return send(200, engine.policies().map((p) => ({ id: p.id, insured: p.insured })));
      if (req.method === 'GET' && path === '/v1/audit-queue') return send(200, engine.book(asOf()).queue);
      if (req.method === 'GET' && path === '/v1/guidelines') return send(200, engine.book(asOf()).feedback.rules);
      if (req.method === 'GET' && path === '/v1/guidelines.csv') return send(200, engine.book(asOf()).feedback.csv, 'text/csv');
      if (req.method === 'POST' && path === '/v1/classify') {
        const body = (await readJson(req)) as { text?: unknown };
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 1500) : '';
        if (text.length < 8) throw new BadRequest('text must be at least 8 characters');
        const keywords = classifyLexicon(text);
        if (provider() === 'none') return send(200, { model: null, keywords, reading: null });
        if (!allowModel(req)) return send(429, { error: 'Too many model calls from your address; try again in a few minutes.', keywords });
        const started = Date.now();
        const reading = (await classifyBatch([{ id: 'q', text }])).get('q') ?? null;
        return send(200, { model: lastCall.model, ms: Date.now() - started, keywords, reading, titles: Object.fromEntries((reading?.codes ?? []).map((c) => [c.classCode, CLASSES[c.classCode]?.title ?? c.classCode])) });
      }
      if (req.method === 'POST' && path === '/v1/signals') {
        const body = await readJson(req);
        if (!allowModel(req)) return send(429, { error: 'Too many model calls from your address; try again in a few minutes.' });
        const target = opts.freshEngine ? await opts.freshEngine() : engine;
        const started = Date.now();
        const r = await ingestSignal(target, body, url.searchParams.get('asOf') ?? undefined);
        return send(201, { ...r, model: provider() === 'none' ? null : lastCall.model, ms: Date.now() - started });
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      if (err instanceof BadRequest) return send(400, { error: err.message });
      console.error(err);
      return send(500, { error: 'internal error' });
    }
  };
}

function governing(p: Policy): string {
  return p.estimated.slice().sort((a, b) => b.payroll - a.payroll)[0]?.classCode ?? '';
}

/** Everything the desk drawer shows for one policy, computed now. */
function detail(engine: Engine, p: Policy) {
  const c = engine.contexts().get(p.id)!;
  const end = c.audit ? c.audit.completedAt : p.expiry;
  const series = [];
  for (let m = p.effective; m <= end; m = addMonths(m, 1)) {
    const n = engine.nowcast(p.id, m)!;
    series.push({ asOf: m, status: n.status, estimate: n.estimatePremium, p10: n.p10, p50: n.p50, p90: n.p90, driver: n.driver });
  }
  const last = engine.nowcast(p.id, addDays(p.expiry, -1))!;
  const rated = c.audit ? rateAudit(c.audit, p.emr) : null;
  return {
    policy: { id: p.id, insured: p.insured, broker: p.broker, effective: p.effective, expiry: p.expiry, emr: p.emr, paygo: p.paygo, estimated: p.estimated, depositPremium: p.depositPremium },
    submission: { id: c.submission.id, operations: c.submission.operations, gia: c.submission.gia, classification: { ...c.submission.classification, title: classTitle(c.submission.classification.wcCode) } },
    series,
    finalForecast: { asOf: last.asOf, p10: last.p10, p50: last.p50, p90: last.p90, estimate: last.estimatePremium, driver: last.driver, components: last.components },
    evidence: last.evidence,
    audit: c.audit && rated ? { completedAt: c.audit.completedAt, premium: rated.premium, variance: rated.premium - last.estimatePremium, rawPayroll: rated.rawPayroll, ratedPayroll: rated.ratedPayroll, notes: rated.notes, employees: c.audit.employees.length } : null,
  };
}

/** The homepage policy, month by month (the scene and the chapter copy read this). */
function story(engine: Engine) {
  const c = engine.contexts().get(STORY_POLICY)!;
  const p = c.policy;
  const months: string[] = [];
  for (let m = p.effective; m <= p.expiry; m = addMonths(m, 1)) months.push(m);
  const series = months.map((m) => {
    const n = engine.nowcast(p.id, m < p.expiry ? m : addDays(p.expiry, -1))!;
    return { asOf: m, p10: n.p10, p50: n.p50, p90: n.p90, driver: n.driver, top: n.components[0]?.label ?? null };
  });
  const monthIndex = (iso: string) => Math.max(0, months.findIndex((m, i) => iso >= m && (i === months.length - 1 || iso < months[i + 1]!)));
  const end = engine.nowcast(p.id, addDays(p.expiry, -1))!;
  const signals = c.signals
    .filter((s) => s.signal.observedAt >= p.effective && s.signal.observedAt < p.expiry && ['job_posting', 'permit', 'website_change', 'headcount'].includes(s.signal.kind))
    .map((s) => ({ id: s.signal.id, kind: s.signal.kind, observedAt: s.signal.observedAt, month: monthIndex(s.signal.observedAt), label: s.signal.kind === 'headcount' ? `${s.signal.value} on the team page` : (s.reading?.codes[0]?.quote ?? s.signal.text ?? '').slice(0, 64), code: s.reading?.codes[0]?.classCode ?? null }))
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  return {
    policyId: p.id, insured: p.insured.name, city: `${p.insured.city}, ${p.insured.state}`, effective: p.effective, expiry: p.expiry,
    estimate: end.estimatePremium, series, signals,
    audit: c.audit ? rateAudit(c.audit, p.emr).premium : null, auditAt: c.audit?.completedAt ?? null, auditMonth: months.length - 1,
    firstAlert: series.find((s) => s.driver !== 'none')?.asOf ?? null, paintLine: 'WHAT THEY DECLARED',
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  // Some hosts (Vercel) parse the body before the handler runs.
  const pre = (req as IncomingMessage & { body?: unknown }).body;
  if (pre !== undefined) return typeof pre === 'string' ? JSON.parse(pre) : pre;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64_000) throw new BadRequest('body too large');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BadRequest('body must be JSON');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const engine = await loadEngine();
  const port = Number(process.env.PORT ?? 8790);
  createServer(handler(engine, { freshEngine: loadEngine })).listen(port, () => console.log(`Tideline API on http://localhost:${port} (${engine.policies().length} policies)`));
}
