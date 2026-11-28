/** Date helpers on ISO dates (YYYY-MM-DD), all in UTC. */

export function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Share of the policy term [effective, expiry) that has passed by `asOf`, clamped to 0..1. */
export function termFraction(effective: string, expiry: string, asOf: string): number {
  const total = daysBetween(effective, expiry);
  return Math.min(1, Math.max(0, daysBetween(effective, asOf) / total));
}

/** First day of every month from `from` to `to`, inclusive. */
export function monthStarts(from: string, to: string): string[] {
  const out: string[] = [];
  let m = `${from.slice(0, 7)}-01`;
  while (m <= to) {
    out.push(m);
    m = addMonths(m, 1);
  }
  return out;
}
