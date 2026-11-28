import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { generateBook } from './data/generate.ts';
import type { Signal, TidelineEvent } from './domain/types.ts';
import { provider } from './engine/llm.ts';
import { Engine } from './pipeline/engine.ts';

/** Loads the engine for the API and MCP server: the book from data/, read with the keyword reader. */

export const DEFAULT_AS_OF = '2025-10-01';

export async function loadEngine(): Promise<Engine> {
  loadEnv();
  const file = new URL('../data/book.json', import.meta.url);
  const events: TidelineEvent[] = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { events: TidelineEvent[] }).events : generateBook().events;
  const engine = new Engine();
  // The demo book itself is read with the keyword reader, so start-up makes no model calls.
  // Model calls happen live, for what a visitor asks: notes, new signals, pasted text.
  await engine.ingest(events, false);
  return engine;
}

export function asOfParam(v: unknown): string {
  const s = typeof v === 'string' && v ? v : DEFAULT_AS_OF;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new BadRequest('asOf must be a date like 2025-10-01');
  return s;
}

export class BadRequest extends Error {}

/** A new in-term signal, validated at the boundary before it reaches the event log. */
const party = z.object({
  name: z.string().min(2).max(200),
  dba: z.string().max(200).optional(),
  fein: z.string().regex(/^\d{2}-?\d{7}$/).optional(),
  street: z.string().max(200).default(''),
  city: z.string().max(100).default(''),
  state: z.enum(['GA', 'NC', 'AZ', 'TN', 'FL']),
  zip: z.string().max(10).default(''),
  phone: z.string().max(30).optional(),
  website: z.string().url().max(300).optional(),
});
export const signalInput = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
  kind: z.enum(['headcount', 'job_posting', 'website_change', 'permit', 'coi_on_file', 'payroll_report', 'endorsement']),
  observedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.string().max(500),
  confidence: z.number().min(0).max(1).default(0.8),
  subject: party,
  text: z.string().max(4000).optional(),
  value: z.number().finite().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/** Ingest one signal; report how it was matched and read, and how the policy's forecast moved. */
export async function ingestSignal(engine: Engine, input: unknown, asOf?: string) {
  const parsed = signalInput.safeParse(input);
  if (!parsed.success) throw new BadRequest(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const signal = parsed.data as Signal;
  const at = asOf ?? signal.observedAt;
  const match = engine.store.matches().get(signal.id);
  if (match) throw new BadRequest(`signal ${signal.id} was already ingested`);
  const before = new Map(engine.policies().map((p) => [p.id, engine.nowcast(p.id, at)]));
  await engine.ingest([{ id: `evt_${signal.id}`, ts: signal.observedAt, type: 'signal', payload: signal }], provider() !== 'none');
  const m = engine.store.matches().get(signal.id)!;
  const reading = engine.store.readings().get(signal.id) ?? null;
  const after = m.status === 'matched' && m.policyId ? engine.nowcast(m.policyId, at) : null;
  const prior = m.policyId ? before.get(m.policyId) ?? null : null;
  return {
    match: m,
    reading,
    policyId: m.status === 'matched' ? m.policyId : null,
    forecast: after && prior ? { asOf: at, before: pick(prior), after: pick(after) } : null,
  };
}

function pick(n: NonNullable<ReturnType<Engine['nowcast']>>) {
  return { p10: n.p10, p50: n.p50, p90: n.p90, estimate: n.estimatePremium, driver: n.driver, pAdditional: n.pAdditional };
}

function loadEnv(): void {
  const f = new URL('../.env', import.meta.url);
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
}
