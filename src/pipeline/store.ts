import { DatabaseSync } from 'node:sqlite';
import type { TidelineEvent } from '../domain/types.ts';
import type { OpsReading } from '../engine/classify.ts';
import type { MatchResult } from '../engine/match.ts';

/**
 * Append-only event log plus the derived tables its consumers write. It uses SQLite through
 * node:sqlite, so there is nothing to install.
 *
 * - Events are keyed by id: appending the same event twice is a no-op.
 * - Each consumer keeps a cursor on ARRIVAL order (the row sequence), not on the event's own
 *   date: a permit dated last month that arrives today must still be processed.
 * - Derived rows are keyed by the event that caused them, so re-running a consumer over the
 *   same events rewrites identical rows. Replaying the log from scratch reproduces every table.
 *
 * In production the log is a Kafka topic per event type and the cursors are consumer-group
 * offsets; the contract (idempotent, ordered, replayable) is the same.
 */
export class Store {
  readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, ts TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_order ON events (ts, id);
      CREATE TABLE IF NOT EXISTS cursors (consumer TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS matches (signal_id TEXT PRIMARY KEY, policy_id TEXT, score REAL NOT NULL, status TEXT NOT NULL, reasons TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS readings (signal_id TEXT PRIMARY KEY, method TEXT NOT NULL, codes TEXT NOT NULL);
    `);
  }

  /** Returns how many events were new. */
  append(events: TidelineEvent[]): number {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO events (id, ts, type, payload) VALUES (?, ?, ?, ?)');
    let added = 0;
    this.db.exec('BEGIN');
    try {
      for (const e of events) added += Number(stmt.run(e.id, e.ts, e.type, JSON.stringify(e.payload)).changes);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return added;
  }

  events(upTo?: string): TidelineEvent[] {
    const rows = (upTo
      ? this.db.prepare('SELECT id, ts, type, payload FROM events WHERE ts <= ? ORDER BY ts, id').all(upTo)
      : this.db.prepare('SELECT id, ts, type, payload FROM events ORDER BY ts, id').all()) as { id: string; ts: string; type: string; payload: string }[];
    return rows.map((r) => ({ id: r.id, ts: r.ts, type: r.type, payload: JSON.parse(r.payload) }) as TidelineEvent);
  }

  /** Events that arrived after this consumer's cursor, in arrival order, with their sequence. */
  pending(consumer: string): { seq: number; event: TidelineEvent }[] {
    const c = this.db.prepare('SELECT seq FROM cursors WHERE consumer = ?').get(consumer) as { seq: number } | undefined;
    const rows = this.db.prepare('SELECT rowid AS seq, id, ts, type, payload FROM events WHERE rowid > ? ORDER BY rowid').all(c?.seq ?? 0) as { seq: number; id: string; ts: string; type: string; payload: string }[];
    return rows.map((r) => ({ seq: r.seq, event: { id: r.id, ts: r.ts, type: r.type, payload: JSON.parse(r.payload) } as TidelineEvent }));
  }

  advance(consumer: string, seq: number): void {
    this.db.prepare('INSERT INTO cursors (consumer, seq) VALUES (?, ?) ON CONFLICT(consumer) DO UPDATE SET seq = excluded.seq').run(consumer, seq);
  }

  /** Signals not attached to any policy yet (unmatched or awaiting review). */
  unattached(): string[] {
    return (this.db.prepare("SELECT signal_id FROM matches WHERE status <> 'matched'").all() as { signal_id: string }[]).map((r) => r.signal_id);
  }

  event(id: string): TidelineEvent | null {
    const r = this.db.prepare('SELECT id, ts, type, payload FROM events WHERE id = ?').get(id) as { id: string; ts: string; type: string; payload: string } | undefined;
    return r ? ({ id: r.id, ts: r.ts, type: r.type, payload: JSON.parse(r.payload) } as TidelineEvent) : null;
  }

  putMatch(signalId: string, m: MatchResult): void {
    this.db.prepare('INSERT OR REPLACE INTO matches (signal_id, policy_id, score, status, reasons) VALUES (?, ?, ?, ?, ?)').run(signalId, m.policyId, m.score, m.status, JSON.stringify(m.reasons));
  }

  putReading(signalId: string, r: OpsReading): void {
    this.db.prepare('INSERT OR REPLACE INTO readings (signal_id, method, codes) VALUES (?, ?, ?)').run(signalId, r.method, JSON.stringify(r.codes));
  }

  matches(): Map<string, MatchResult> {
    const rows = this.db.prepare('SELECT signal_id, policy_id, score, status, reasons FROM matches').all() as { signal_id: string; policy_id: string | null; score: number; status: MatchResult['status']; reasons: string }[];
    return new Map(rows.map((r) => [r.signal_id, { policyId: r.policy_id, score: r.score, status: r.status, reasons: JSON.parse(r.reasons) as string[] }]));
  }

  readings(): Map<string, OpsReading> {
    const rows = this.db.prepare('SELECT signal_id, method, codes FROM readings').all() as { signal_id: string; method: OpsReading['method']; codes: string }[];
    return new Map(rows.map((r) => [r.signal_id, { method: r.method, codes: JSON.parse(r.codes) }]));
  }

  count(table: 'events' | 'matches' | 'readings'): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }
}
