import { CLASSES } from '../domain/classes.ts';
import { completeJson } from './llm.ts';

/**
 * Reads the free text of a signal (job post, services page, permit) and says which class codes
 * the described work belongs to, with a confidence and the exact words that support it.
 *
 * Two methods, same output:
 * - lexicon: keyword hits per class. Always available, no network, the baseline in the eval.
 * - llm:     a model reads the text. Its quote must be an exact substring of the text, so every
 *            claim can be checked against the source; a code without a verbatim quote is dropped.
 */

export type OpsCode = { classCode: string; confidence: number; quote: string };
export type OpsReading = { codes: OpsCode[]; method: 'lexicon' | 'llm' };

export function classifyLexicon(text: string): OpsReading {
  const lower = text.toLowerCase();
  const codes: OpsCode[] = [];
  for (const c of Object.values(CLASSES)) {
    const hits = c.keywords.filter((k) => lower.includes(k));
    if (!hits.length) continue;
    codes.push({ classCode: c.code, confidence: Math.min(0.92, 0.55 + 0.15 * hits.length), quote: sentenceAround(text, hits[0]!) });
  }
  return { codes: codes.sort((a, b) => b.confidence - a.confidence), method: 'lexicon' };
}

function sentenceAround(text: string, keyword: string): string {
  const i = text.toLowerCase().indexOf(keyword);
  const start = Math.max(text.lastIndexOf('.', i) + 1, text.lastIndexOf(':', i) + 1, 0);
  const endDot = text.indexOf('.', i + keyword.length);
  return text.slice(start, endDot === -1 ? text.length : endDot + 1).trim();
}

const SYSTEM = `You read short texts about small businesses (job posts, website service pages, building permits) and say which workers' compensation class codes the described WORK falls under.
Use only these codes:
${Object.values(CLASSES).map((c) => `${c.code}: ${c.title}`).join('\n')}
Rules: office, billing and scheduling roles are 8810; outside sales and estimators are 8742. A business name alone is not evidence. Only code work the text actually describes.
For every code give "quote": an exact, verbatim substring of the text (copy it character for character) that shows the work, and "confidence" between 0 and 1.
Reply with JSON only: {"items":[{"id":"...","codes":[{"code":"5551","confidence":0.9,"quote":"..."}]}]}`;

/** Quotes the model returned that are not in the source text (counted for the eval). */
export const dropped = { count: 0 };

/**
 * Find the model's quote in the source, ignoring case, spacing and trailing punctuation, and
 * return the source's own wording. Returns null if the words are not there.
 */
export function locate(text: string, quote: string): string | null {
  const collapse = (x: string) => x.replace(/\s+/g, ' ').trim();
  const source = collapse(text);
  const q = collapse(quote).toLowerCase().replace(/[.,;:!]+$/, '');
  if (q.length < 4) return null;
  const i = source.toLowerCase().indexOf(q);
  return i < 0 ? null : source.slice(i, i + q.length);
}

type LlmItems = { items?: { id?: string; codes?: { code?: string; confidence?: number; quote?: string }[] }[] };

/** Classify many texts with as few calls as possible; falls back to the lexicon per item. */
export async function classifyBatch(items: { id: string; text: string }[], batchSize = 10): Promise<Map<string, OpsReading>> {
  const out = new Map<string, OpsReading>();
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const user = JSON.stringify({ items: chunk.map((c) => ({ id: c.id, text: c.text })) });
    const res = await completeJson<LlmItems>(SYSTEM, user, 1800);
    const byId = new Map((res?.items ?? []).map((it) => [it.id, it]));
    for (const c of chunk) {
      const it = byId.get(c.id);
      if (!it) { out.set(c.id, classifyLexicon(c.text)); continue; }
      const codes = new Map<string, OpsCode>();
      for (const k of it.codes ?? []) {
        if (!k.code || !CLASSES[k.code] || !k.quote) continue;
        const quote = locate(c.text, k.quote);
        if (!quote) { dropped.count++; continue; } // not in the source text: dropped
        codes.set(k.code, { classCode: k.code, confidence: Math.max(0, Math.min(1, k.confidence ?? 0.5)), quote });
      }
      // The keyword reading is a safety net: it can add a code the model missed, never remove one.
      for (const k of classifyLexicon(c.text).codes) if (!codes.has(k.classCode)) codes.set(k.classCode, k);
      out.set(c.id, { codes: [...codes.values()].sort((a, b) => b.confidence - a.confidence), method: 'llm' });
    }
  }
  return out;
}
