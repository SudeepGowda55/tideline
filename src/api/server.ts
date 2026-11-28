import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { explain } from '../engine/explain.ts';
import type { Engine } from '../pipeline/engine.ts';
import { asOfParam, BadRequest, ingestSignal, loadEngine } from '../runtime.ts';

/**
 * REST API over the engine. Read endpoints take ?asOf=YYYY-MM-DD (default 2025-10-01) and
 * answer as the book stood that day. POST /v1/signals feeds a new in-term signal through the
 * same pipeline (validate -> append -> match -> read -> re-forecast).
 *
 *   GET  /health
 *   GET  /v1/book?asOf=                    book totals, alerts, audit queue, learned rules
 *   GET  /v1/policies?asOf=                every policy's forecast, compact
 *   GET  /v1/policies/:id/nowcast?asOf=    one forecast with components and evidence
 *   GET  /v1/policies/:id/explain?asOf=    the note for an underwriter
 *   GET  /v1/audit-queue?asOf=             which audits to send a field auditor to
 *   GET  /v1/guidelines?asOf=              learned rules (JSON); .csv for GIA's CSV format
 *   POST /v1/signals                       ingest one signal (JSON body, see runtime.ts)
 */

export function handler(engine: Engine) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' });
      res.end(type === 'application/json' ? JSON.stringify(body, null, 1) : String(body));
    };
    try {
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const asOf = () => asOfParam(url.searchParams.get('asOf'));
      if (req.method === 'GET' && path === '/health') return send(200, { ok: true, policies: engine.policies().length, events: engine.store.count('events') });
      if (req.method === 'GET' && path === '/v1/book') {
        const b = engine.book(asOf());
        return send(200, { ...b, feedback: { rules: b.feedback.rules, bookRate: b.feedback.bookRate, audited: b.feedback.audited } });
      }
      if (req.method === 'GET' && path === '/v1/policies') {
        const at = asOf();
        return send(200, engine.policies().flatMap((p) => {
          const n = engine.nowcast(p.id, at);
          return n ? [{ policyId: p.id, insured: p.insured.name, status: n.status, estimate: n.estimatePremium, p10: n.p10, p50: n.p50, p90: n.p90, driver: n.driver, pAdditional: n.pAdditional, pReturn: n.pReturn }] : [];
        }));
      }
      const m = path.match(/^\/v1\/policies\/([A-Za-z0-9-]+)\/(nowcast|explain)$/);
      if (req.method === 'GET' && m) {
        const n = engine.nowcast(m[1]!, asOf());
        if (!n) return send(404, { error: 'unknown policy, or not yet in force on that date' });
        if (m[2] === 'nowcast') return send(200, n);
        const policy = engine.policies().find((p) => p.id === m[1])!;
        return send(200, await explain(policy, n));
      }
      if (req.method === 'GET' && path === '/v1/audit-queue') return send(200, engine.book(asOf()).queue);
      if (req.method === 'GET' && path === '/v1/guidelines') return send(200, engine.book(asOf()).feedback.rules);
      if (req.method === 'GET' && path === '/v1/guidelines.csv') return send(200, engine.book(asOf()).feedback.csv, 'text/csv');
      if (req.method === 'POST' && path === '/v1/signals') {
        const body = await readJson(req);
        return send(201, await ingestSignal(engine, body, url.searchParams.get('asOf') ?? undefined));
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      if (err instanceof BadRequest) return send(400, { error: err.message });
      console.error(err);
      return send(500, { error: 'internal error' });
    }
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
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
  const port = Number(process.env.PORT ?? 8787);
  createServer(handler(engine)).listen(port, () => console.log(`Tideline API on http://localhost:${port} (${engine.policies().length} policies)`));
}
