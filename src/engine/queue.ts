import type { Nowcast } from './nowcast.ts';

/**
 * Which audits deserve a field auditor? Carriers choose between a physical audit, a cheaper
 * mail/phone audit, and waiving small stable accounts. Tideline ranks the policies that are
 * expiring or waiting for audit by how much premium is likely to move, using the forecast's
 * expected absolute variance rather than the account's size.
 */

export type QueueItem = {
  policyId: string;
  insured: string;
  expiry: string;
  estimatePremium: number;
  expectedAbsVariance: number;
  driver: Nowcast['driver'];
  recommendation: 'field audit' | 'mail or phone audit' | 'waive or voluntary';
  why: string;
};

const SEVERE = new Set(['misclassification', 'uninsured_subcontractors', 'new_operations']);

export function auditQueue(items: { nowcast: Nowcast; insured: string; expiry: string }[], asOf: string, horizonDays = 60): QueueItem[] {
  const horizon = new Date(Date.parse(`${asOf}T00:00:00Z`) + horizonDays * 86_400_000).toISOString().slice(0, 10);
  return items
    .filter(({ nowcast: n, expiry }) => n.status !== 'audited' && expiry <= horizon)
    .map(({ nowcast: n, insured, expiry }) => {
      const big = n.expectedAbsVariance >= Math.max(2500, 0.15 * n.estimatePremium);
      const recommendation: QueueItem['recommendation'] = big || SEVERE.has(n.driver) ? 'field audit' : n.expectedAbsVariance >= Math.max(500, 0.05 * n.estimatePremium) ? 'mail or phone audit' : 'waive or voluntary';
      const top = n.components.find((c) => c.driver !== 'none');
      return {
        policyId: n.policyId,
        insured,
        expiry,
        estimatePremium: n.estimatePremium,
        expectedAbsVariance: n.expectedAbsVariance,
        driver: n.driver,
        recommendation,
        why: top ? `${top.label} (expected ${top.expectedDelta >= 0 ? '+' : '-'}$${Math.abs(top.expectedDelta).toLocaleString('en-US')})` : 'No material change observed',
      };
    })
    .sort((a, b) => b.expectedAbsVariance - a.expectedAbsVariance);
}
