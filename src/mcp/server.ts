import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { explain } from '../engine/explain.ts';
import { DEFAULT_AS_OF, asOfParam, ingestSignal, loadEngine, signalInput } from '../runtime.ts';

/**
 * MCP server: the same engine as tools an agent can call (an underwriting assistant, or a
 * platform that already speaks MCP). Run: node src/mcp/server.ts  (stdio)
 */

const engine = await loadEngine();
const server = new McpServer({ name: 'tideline', version: '0.1.0' });
const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 1) }] });
const asOf = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(DEFAULT_AS_OF).describe('Answer as the book stood on this date (YYYY-MM-DD)');

server.registerTool('list_alerts', {
  title: 'Policies likely to move at audit',
  description: 'Policies whose forecast audit premium differs materially from the estimate, largest first, with the main driver.',
  inputSchema: { asOf },
}, async (a) => {
  const b = engine.book(asOfParam(a.asOf));
  return json(b.alerts.map((x) => ({ policyId: x.policyId, insured: x.insured, broker: x.broker, driver: x.driver, estimate: x.estimatePremium, p10: x.p10, p50: x.p50, p90: x.p90, pAdditional: x.pAdditional, pReturn: x.pReturn })));
});

server.registerTool('get_nowcast', {
  title: 'Forecast one policy',
  description: 'Forecast audit premium (P10/P50/P90) for one policy, with the modules that moved it and the evidence each one cites.',
  inputSchema: { policyId: z.string().regex(/^POL-\d+$/), asOf },
}, async (a) => {
  const n = engine.nowcast(a.policyId, asOfParam(a.asOf));
  return n ? json(n) : json({ error: 'unknown policy, or not yet in force on that date' });
});

server.registerTool('explain_policy', {
  title: 'Underwriter note',
  description: 'A short plain-English note for an underwriter or premium auditor, citing evidence ids, plus the recommended action.',
  inputSchema: { policyId: z.string().regex(/^POL-\d+$/), asOf },
}, async (a) => {
  const n = engine.nowcast(a.policyId, asOfParam(a.asOf));
  const p = engine.policies().find((x) => x.id === a.policyId);
  return n && p ? json(await explain(p, n)) : json({ error: 'unknown policy, or not yet in force on that date' });
});

server.registerTool('audit_queue', {
  title: 'Audit selection',
  description: 'Policies expiring within 60 days or awaiting audit, ranked by expected premium movement, with field / mail-phone / waive recommendations.',
  inputSchema: { asOf, limit: z.number().int().min(1).max(100).default(15) },
}, async (a) => json(engine.book(asOfParam(a.asOf)).queue.slice(0, a.limit)));

server.registerTool('suggested_guidelines', {
  title: 'Guidelines learned from audits',
  description: "Underwriting rules learned from completed audits (segments whose additional-premium rate beats the book's at 95% confidence). CSV is a file type GIA accepts for guidelines.",
  inputSchema: { asOf, format: z.enum(['json', 'csv']).default('json') },
}, async (a) => {
  const f = engine.book(asOfParam(a.asOf)).feedback;
  return a.format === 'csv' ? { content: [{ type: 'text' as const, text: f.csv }] } : json(f.rules);
});

server.registerTool('ingest_signal', {
  title: 'Add an in-term signal',
  description: 'Feed one new signal (job post, permit, headcount, services page, certificate, payroll report, endorsement). Returns how it was matched and read, and how the forecast moved.',
  inputSchema: { signal: signalInput, asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
}, async (a) => json(await ingestSignal(engine, a.signal, a.asOf)));

await server.connect(new StdioServerTransport());
