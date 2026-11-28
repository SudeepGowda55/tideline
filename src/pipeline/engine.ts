import type { AuditReport, Policy, RatingLine, Submission, TidelineEvent } from '../domain/types.ts';
import { auditOutcome, learnRules, rulesToCsv, type AuditOutcome } from '../engine/feedback.ts';
import { Matcher } from '../engine/match.ts';
import { nowcast, type MatchedSignal, type Nowcast, type PolicyContext } from '../engine/nowcast.ts';
import { auditQueue, type QueueItem } from '../engine/queue.ts';
import { runReader, runResolver } from './consumers.ts';
import { Store } from './store.ts';

/**
 * The read model over the event log: rebuilds each policy's context from events + matches +
 * readings, and answers "what does the book look like as of date X". Used by the build
 * script, the REST API and the MCP server alike.
 */

export type BookState = {
  asOf: string;
  inForce: number;
  estimatePremium: number;
  forecastPremium: number;
  expectedAdditional: number;
  expectedReturn: number;
  alerts: (Nowcast & { insured: string; broker: string })[];
  queue: QueueItem[];
  audited: number;
  feedback: { rules: ReturnType<typeof learnRules>['rules']; bookRate: number; audited: number; csv: string };
};

export class Engine {
  readonly store: Store;
  private matcher = new Matcher();
  private ctx: Map<string, PolicyContext> | null = null;
  private cache = new Map<string, Nowcast>();

  constructor(store = new Store()) {
    this.store = store;
  }

  /** Append events and run both consumers. Returns how many events were new. */
  async ingest(events: TidelineEvent[], useLlm: boolean): Promise<number> {
    const added = this.store.append(events);
    runResolver(this.store, this.matcher);
    await runReader(this.store, useLlm);
    this.ctx = null;
    this.cache.clear();
    return added;
  }

  contexts(): Map<string, PolicyContext> {
    if (this.ctx) return this.ctx;
    const submissions = new Map<string, Submission>();
    const ctx = new Map<string, PolicyContext>();
    const audits = new Map<string, AuditReport>();
    const matches = this.store.matches();
    const readings = this.store.readings();
    const signals = new Map<string, MatchedSignal[]>();
    for (const e of this.store.events()) {
      if (e.type === 'submission') submissions.set(e.payload.id, e.payload);
      else if (e.type === 'policy_bound') ctx.set(e.payload.id, { policy: e.payload, submission: submissions.get(e.payload.submissionId)!, signals: [] });
      else if (e.type === 'audit_completed') audits.set(e.payload.policyId, e.payload.report);
      else if (e.type === 'signal') {
        const m = matches.get(e.payload.id);
        if (m?.status !== 'matched' || !m.policyId) continue;
        const reading = readings.get(e.payload.id);
        signals.set(m.policyId, [...(signals.get(m.policyId) ?? []), { signal: e.payload, ...(reading ? { reading } : {}) }]);
      }
    }
    for (const [id, c] of ctx) {
      c.signals = signals.get(id) ?? [];
      const a = audits.get(id);
      if (a) c.audit = a;
    }
    this.ctx = ctx;
    return ctx;
  }

  policies(): Policy[] {
    return [...this.contexts().values()].map((c) => c.policy);
  }

  nowcast(policyId: string, asOf: string): Nowcast | null {
    const c = this.contexts().get(policyId);
    if (!c || asOf < c.policy.effective) return null;
    const k = `${policyId}|${asOf}`;
    let n = this.cache.get(k);
    if (!n) {
      n = nowcast(c, asOf);
      this.cache.set(k, n);
    }
    return n;
  }

  /** The estimate in force at audit time (original or endorsed). */
  estimateAtAudit(c: PolicyContext): RatingLine[] {
    let est = c.policy.estimated;
    for (const m of c.signals) if (m.signal.kind === 'endorsement' && m.signal.data?.estimated) est = m.signal.data.estimated as RatingLine[];
    return est;
  }

  outcomes(asOf: string): AuditOutcome[] {
    return [...this.contexts().values()].filter((c) => c.audit && c.audit.completedAt <= asOf).map((c) => auditOutcome(c.policy, c.submission, this.estimateAtAudit(c), c.audit!));
  }

  book(asOf: string): BookState {
    const rows = [...this.contexts().values()].flatMap((c) => {
      const n = this.nowcast(c.policy.id, asOf);
      return n ? [{ c, n }] : [];
    });
    const open = rows.filter((r) => r.n.status !== 'audited');
    const learned = learnRules(this.outcomes(asOf));
    return {
      asOf,
      inForce: rows.filter((r) => r.n.status === 'in_term').length,
      estimatePremium: sum(open.map((r) => r.n.estimatePremium)),
      forecastPremium: sum(open.map((r) => r.n.mean)),
      expectedAdditional: sum(open.map((r) => Math.max(0, r.n.mean - r.n.estimatePremium))),
      expectedReturn: sum(open.map((r) => Math.max(0, r.n.estimatePremium - r.n.mean))),
      alerts: open.filter((r) => r.n.driver !== 'none').map((r) => ({ ...r.n, insured: r.c.policy.insured.name, broker: r.c.policy.broker })).sort((a, b) => Math.abs(b.p50 - b.estimatePremium) - Math.abs(a.p50 - a.estimatePremium)),
      queue: auditQueue(open.map((r) => ({ nowcast: r.n, insured: r.c.policy.insured.name, expiry: r.c.policy.expiry })), asOf),
      audited: rows.length - open.length,
      feedback: { ...learned, csv: rulesToCsv(learned.rules, asOf) },
    };
  }
}

function sum(xs: number[]): number {
  return Math.round(xs.reduce((s, x) => s + x, 0));
}
