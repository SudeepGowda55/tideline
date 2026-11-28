import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * One door to an LLM, for the two jobs that need language: reading unstructured signals and
 * writing alert narratives. Every response is cached on disk by (provider, model, prompt), so
 * a rebuild replays the cache and the hosted demo never calls a model.
 *
 * Providers are OpenAI-compatible chat endpoints. Develop on the free ones (Groq, Mistral);
 * run the final pass on OpenAI.
 */

export type Provider = 'groq' | 'mistral' | 'openai' | 'none';

const ENDPOINTS: Record<Exclude<Provider, 'none'>, { url: string; key: string; model: string }> = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', key: 'GROQ_API_KEY', model: process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b' },
  mistral: { url: 'https://api.mistral.ai/v1/chat/completions', key: 'MISTRAL_API_KEY', model: process.env.MISTRAL_MODEL ?? 'mistral-small-latest' },
  openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'OPENAI_API_KEY', model: process.env.OPENAI_MODEL ?? 'gpt-5.4-mini' },
};

const CACHE_FILE = new URL('../../data/llm-cache.json', import.meta.url);
type CacheEntry = { content: string; usage?: { in: number; out: number } };
/** prompt hash -> "provider:model" -> response */
type Cache = Record<string, Record<string, CacheEntry>>;
let cache: Cache | null = null;
export const usage = { calls: 0, cached: 0, inputTokens: 0, outputTokens: 0, replayedFrom: '' };
/** The most recent real call: who answered and how long it took (shown on the live site). */
export const lastCall = { model: '', ms: 0 };
/** LLM_CACHE=off (the live site): never read or write the disk cache; every answer is a real call. */
const cacheOff = () => process.env.LLM_CACHE === 'off';

function loadCache(): Cache {
  if (!cache) cache = existsSync(CACHE_FILE) ? (JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Cache) : {};
  return cache;
}

export function saveCache(): void {
  if (cache) writeFileSync(CACHE_FILE, JSON.stringify(cache) + '\n');
}

export function provider(): Provider {
  const p = (process.env.LLM_PROVIDER ?? 'none') as Provider;
  if (p !== 'none' && !process.env[ENDPOINTS[p].key]) return 'none';
  return p;
}

export function modelName(): string {
  const p = provider();
  return p === 'none' ? 'none' : ENDPOINTS[p].model;
}

/**
 * JSON completion. With a provider configured, its own cached answer is reused or a call is
 * made. With none, any cached answer is replayed (OpenAI's first), so the hosted build and CI
 * reproduce the final run without a key. Returns null when nothing is available.
 */
export async function completeJson<T>(system: string, user: string, maxTokens = 1200): Promise<T | null> {
  const p = provider();
  const slot = cacheOff() ? {} : (loadCache()[promptKey(system, user)] ??= {});
  if (p === 'none') {
    const replay = Object.entries(slot).sort(([a], [b]) => Number(b.startsWith('openai')) - Number(a.startsWith('openai')))[0];
    if (!replay) return null;
    usage.cached++;
    usage.replayedFrom = replay[0];
    return safeParse<T>(replay[1].content);
  }
  const ep = ENDPOINTS[p];
  const id = `${p}:${ep.model}`;
  const hit = slot[id];
  if (hit) {
    usage.cached++;
    return safeParse<T>(hit.content);
  }

  const body: Record<string, unknown> = {
    model: ep.model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_object' },
  };
  if (p === 'openai') { body.max_completion_tokens = maxTokens; body.reasoning_effort = 'low'; }
  else { body.max_tokens = maxTokens; if (p === 'groq' && ep.model.includes('gpt-oss')) body.reasoning_effort = 'low'; }

  const started = Date.now();
  const attempts = cacheOff() ? 2 : 5; // a live request must not hang on retries
  for (let attempt = 0; attempt < attempts; attempt++) {
    const res = await fetch(ep.url, { method: 'POST', headers: { Authorization: `Bearer ${process.env[ep.key]}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, (cacheOff() ? 700 : 2000) * 2 ** attempt));
      continue;
    }
    if (!res.ok) throw new Error(`${p} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
    const content = data.choices[0]?.message.content ?? '';
    usage.calls++;
    lastCall.model = `${p}/${ep.model}`;
    lastCall.ms = Date.now() - started;
    usage.inputTokens += data.usage?.prompt_tokens ?? 0;
    usage.outputTokens += data.usage?.completion_tokens ?? 0;
    slot[id] = { content, ...(data.usage ? { usage: { in: data.usage.prompt_tokens, out: data.usage.completion_tokens } } : {}) };
    return safeParse<T>(content);
  }
  return null;
}

function promptKey(system: string, user: string): string {
  return createHash('sha256').update(`${system}\n---\n${user}`).digest('hex').slice(0, 32);
}

function safeParse<T>(s: string): T | null {
  try {
    return JSON.parse(s) as T;
  } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]) as T; } catch { return null; }
  }
}
