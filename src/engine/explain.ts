import type { Policy } from '../domain/types.ts';
import { completeJson, lastCall } from './llm.ts';
import type { Nowcast } from './nowcast.ts';

/**
 * The note an underwriter or premium auditor reads. The facts come from the nowcast; the
 * model only phrases them, must cite evidence ids, and any citation that doesn't exist is
 * removed. Without a model, a template writes the same note from the same facts.
 */

export type Explanation = { summary: string; action: string; method: 'llm' | 'template'; model?: string; ms?: number };

const ACTIONS: Record<string, string> = {
  under_declaration: 'Request a mid-term payroll statement and revise the estimate (endorsement) now rather than at audit.',
  misclassification: 'Ask the insured to document duties for clerical/sales staff; re-rate to the field class if they work on job sites.',
  new_operations: 'Contact the broker about the new operation; endorse the class and confirm it is within appetite.',
  uninsured_subcontractors: 'Request certificates of insurance for the named subcontractors before audit.',
  return_premium: 'Lower the estimate now so the insured is not over-billed until audit.',
  none: 'No action.',
};

export function templateExplanation(policy: Policy, n: Nowcast): Explanation {
  const delta = n.p50 - n.estimatePremium;
  const lines = n.components.filter((c) => c.driver !== 'none').slice(0, 3).map((c) => `${c.label} (${c.expectedDelta >= 0 ? '+' : '-'}$${fmt(Math.abs(c.expectedDelta))}, ${Math.round(c.probability * 100)}% likely) ${c.evidence.slice(0, 2).map((e) => `[${e}]`).join('')}`);
  return {
    summary: `${policy.insured.name}: the audit is forecast at $${fmt(n.p50)} (range $${fmt(n.p10)}-$${fmt(n.p90)}) against a $${fmt(n.estimatePremium)} estimate, ${delta >= 0 ? 'an additional' : 'a return'} premium of about $${fmt(Math.abs(delta))}. ${lines.join('; ')}.`,
    action: ACTIONS[n.driver] ?? ACTIONS.none!,
    method: 'template',
  };
}

const SYSTEM = `You write a short note for a workers' compensation underwriter or premium auditor about one policy, mid-term.
Use only the facts provided. Do not add numbers that are not in the facts. Cite evidence by id in square brackets, e.g. [E2], right after the claim it supports.
Return JSON: {"summary": "3 sentences max, plain English", "action": "one sentence: what to do now"}`;

export async function explain(policy: Policy, n: Nowcast): Promise<Explanation> {
  const facts = {
    insured: policy.insured.name,
    broker: policy.broker,
    estimate_premium: n.estimatePremium,
    forecast_audit_premium: { p10: n.p10, p50: n.p50, p90: n.p90 },
    probability_additional_premium: n.pAdditional,
    probability_return_premium: n.pReturn,
    main_driver: n.driver,
    components: n.components.map((c) => ({ label: c.label, expected_premium_change: c.expectedDelta, probability: c.probability, evidence: c.evidence })),
    evidence: n.evidence.map((e) => ({ id: e.id, date: e.observedAt, kind: e.kind, quote: e.quote.slice(0, 240), note: e.note })),
    suggested_action: ACTIONS[n.driver],
  };
  const res = await completeJson<{ summary?: string; action?: string }>(SYSTEM, JSON.stringify(facts), 500);
  if (!res?.summary) return templateExplanation(policy, n);
  const valid = new Set(n.evidence.map((e) => e.id));
  // "[E5,E6]", "(E5, E6)" and "[E5]" all become "[E5][E6]", keeping only ids that exist.
  const clean = (s: string) =>
    s
      .replace(/[[(](E\d+(?:\s*,\s*E\d+)*)[\])]/g, (_m, ids: string) => ids.split(/\s*,\s*/).filter((id) => valid.has(id)).map((id) => `[${id}]`).join(''))
      .replace(/\s{2,}/g, ' ')
      .trim();
  return { summary: clean(res.summary), action: clean(res.action ?? ACTIONS[n.driver] ?? ''), method: 'llm', model: lastCall.model, ms: lastCall.ms };
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
