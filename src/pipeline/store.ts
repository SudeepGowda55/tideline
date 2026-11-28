import { DatabaseSync } from 'node:sqlite';
import type { TidelineEvent } from '../domain/types.ts';
import type { OpsReading } from '../engine/classify.ts';
import type { MatchResult } from '../engine/match.ts';

/**
 * Append-only event log plus the derived tables its consumers write. It uses SQLite through
 * node:sqlite, so there is nothing to install.
 *
 * - Events are keyed by id: appending the same event twice is a no-op.
 * - Each consumer keeps a cursor (ts, id) and processes events strictly after it.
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
      CREATE TABLE IF NOT EXISTS cursors (consumer TEXT PRIMARY KEY, ts TEXT NOT NULL, id TEXT NOT NULL);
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

  pending(consumer: string): TidelineEvent[] {
    const c = this.db.prepare('SELECT ts, id FROM cursors WHERE consumer = ?').get(consumer) as { ts: string; id: string } | undefined;
    const rows = (c
      ? this.db.prepare('SELECT id, ts, type, payload FROM events WHERE ts > ? OR (ts = ? AND id > ?) ORDER BY ts, id').all(c.ts, c.ts, c.id)
      : this.db.prepare('SELECT id, ts, type, payload FROM events ORDER BY ts, id').all()) as { id: string; ts: string; type: string; payload: string }[];
    return rows.map((r) => ({ id: r.id, ts: r.ts, type: r.type, payload: JSON.parse(r.payload) }) as TidelineEvent);
  }

  advance(consumer: string, last: TidelineEvent): void {
    this.db.prepare('INSERT INTO cursors (consumer, ts, id) VALUES (?, ?, ?) ON CONFLICT(consumer) DO UPDATE SET ts = excluded.ts, id = excluded.id').run(consumer, last.ts, last.id);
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
