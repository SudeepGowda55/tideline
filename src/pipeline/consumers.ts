import { classifyBatch, classifyLexicon } from '../engine/classify.ts';
import { Matcher } from '../engine/match.ts';
import type { Store } from './store.ts';

/**
 * The two consumers that turn raw signals into facts the forecaster can use:
 *   resolver  which policy is this signal about?   -> matches
 *   reader    what work does its text describe?    -> readings
 * Both process only events after their cursor, and both write rows keyed by signal id.
 */

export function runResolver(store: Store, matcher = new Matcher()): { processed: number; matcher: Matcher } {
  // Rebuild the policy index from every bound policy so far (cheap, and keeps replays exact).
  if (matcher.size === 0) for (const e of store.events()) if (e.type === 'policy_bound') matcher.add(e.payload);
  const pending = store.pending('resolver');
  for (const e of pending) {
    if (e.type === 'policy_bound') matcher.add(e.payload);
    if (e.type === 'signal') store.putMatch(e.payload.id, matcher.match(e.payload.subject));
  }
  const last = pending.at(-1);
  if (last) store.advance('resolver', last);
  return { processed: pending.length, matcher };
}

export async function runReader(store: Store, useLlm: boolean): Promise<{ processed: number; method: string }> {
  const pending = store.pending('reader');
  const texts = pending.flatMap((e) => (e.type === 'signal' && e.payload.text ? [{ id: e.payload.id, text: e.payload.text }] : []));
  if (useLlm) {
    const readings = await classifyBatch(texts);
    for (const [id, r] of readings) store.putReading(id, r);
  } else {
    for (const t of texts) store.putReading(t.id, classifyLexicon(t.text));
  }
  const last = pending.at(-1);
  if (last) store.advance('reader', last);
  return { processed: texts.length, method: useLlm ? 'llm' : 'lexicon' };
}
