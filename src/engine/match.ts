import type { Party, Policy } from '../domain/types.ts';
import { digits, domainOf, nameTokens, normStreet, tokenSimilarity } from '../lib/text.ts';

/**
 * Entity resolution: which policy (if any) is a record about?
 *
 * A job board shows "BLUEJAY ROOFING" in Atlanta, a permit names "Bluejay Roof Co" with a
 * street address, the payroll provider sends the legal name and FEIN. Each record carries a
 * different subset of fields, and look-alike businesses (same trade, similar name, another
 * city) are common, so the decision is a weighted vote over all fields, with a margin check
 * between the best two candidates.
 */

export type MatchResult = {
  policyId: string | null;
  score: number;
  status: 'matched' | 'review' | 'unmatched';
  reasons: string[];
};

export const MATCH_AT = 0.5;
export const REVIEW_AT = 0.32;
const MARGIN = 0.12;

type Candidate = { policy: Policy; tokens: string[]; dbaTokens: string[]; street: string; phone: string; domain: string };

export class Matcher {
  private candidates: Candidate[] = [];

  add(policy: Policy): void {
    if (this.candidates.some((c) => c.policy.id === policy.id)) return;
    const p = policy.insured;
    this.candidates.push({ policy, tokens: nameTokens(p.name), dbaTokens: p.dba ? nameTokens(p.dba) : [], street: normStreet(p.street), phone: digits(p.phone), domain: domainOf(p.website) });
  }

  get size(): number {
    return this.candidates.length;
  }

  match(subject: Party): MatchResult {
    const scored = this.candidates.map((c) => ({ c, ...score(c, subject) })).sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best) return { policyId: null, score: 0, status: 'unmatched', reasons: ['no policies loaded'] };
    const second = scored[1];
    const reasons = [...best.reasons];
    if (best.score >= MATCH_AT && second && best.score - second.score < MARGIN && second.score >= REVIEW_AT) {
      reasons.push(`close second candidate ${second.c.policy.id} (${second.score.toFixed(2)})`);
      return { policyId: best.c.policy.id, score: round(best.score), status: 'review', reasons };
    }
    if (best.score >= MATCH_AT) return { policyId: best.c.policy.id, score: round(best.score), status: 'matched', reasons };
    if (best.score >= REVIEW_AT) return { policyId: best.c.policy.id, score: round(best.score), status: 'review', reasons };
    return { policyId: null, score: round(best.score), status: 'unmatched', reasons };
  }
}

function score(c: Candidate, s: Party): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let total = 0;
  const p = c.policy.insured;

  const fein = digits(s.fein);
  if (fein && digits(p.fein)) {
    if (fein === digits(p.fein)) { total += 0.6; reasons.push('FEIN matches'); }
    else { total -= 0.6; reasons.push('FEIN differs'); }
  }
  const dom = domainOf(s.website);
  if (dom && c.domain) {
    if (dom === c.domain) { total += 0.45; reasons.push('website domain matches'); }
    else total -= 0.15;
  }
  const phone = digits(s.phone);
  if (phone && c.phone) {
    if (phone === c.phone) { total += 0.35; reasons.push('phone matches'); }
    else { total -= 0.2; reasons.push('phone differs'); }
  }

  const t = nameTokens(s.name);
  const sim = Math.max(tokenSimilarity(t, c.tokens), c.dbaTokens.length ? tokenSimilarity(t, c.dbaTokens) : 0);
  const nameScore = Math.max(-0.3, Math.min(0.4, ((sim - 0.75) / 0.25) * 0.4));
  total += nameScore;
  reasons.push(`name similarity ${sim.toFixed(2)}`);

  if (s.state !== p.state) { total -= 0.5; reasons.push(`state ${s.state} vs ${p.state}`); }
  else {
    total += 0.05;
    if (s.city && s.city.toLowerCase() === p.city.toLowerCase()) { total += 0.15; reasons.push('same city'); }
    else if (s.city) { total -= 0.25; reasons.push(`city ${s.city} vs ${p.city}`); }
  }
  const street = normStreet(s.street);
  if (street && c.street) {
    if (street === c.street) { total += 0.2; reasons.push('street address matches'); }
    else total -= 0.1;
  }
  return { score: total, reasons };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
