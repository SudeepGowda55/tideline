/** Normalisation and string similarity for matching the same business across documents. */

const LEGAL_SUFFIXES = new Set(['llc', 'inc', 'co', 'corp', 'corporation', 'company', 'ltd', 'lp', 'llp', 'pllc', 'incorporated', 'limited']);
const STOP = new Set(['the', 'and', 'of']);
const STREET_ABBR: Record<string, string> = { street: 'st', st: 'st', avenue: 'ave', ave: 'ave', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr', boulevard: 'blvd', blvd: 'blvd', lane: 'ln', ln: 'ln', parkway: 'pkwy', pkwy: 'pkwy', highway: 'hwy', hwy: 'hwy', suite: 'ste', ste: 'ste', court: 'ct', ct: 'ct', north: 'n', n: 'n', south: 's', s: 's', east: 'e', e: 'e', west: 'w', w: 'w' };

/** "RIVERA ROOFING & GUTTERS, L.L.C." -> ["rivera", "roofing", "gutters"] */
export function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1')
    .replace(/\./g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !LEGAL_SUFFIXES.has(t) && !STOP.has(t));
}

export function normName(name: string): string {
  return nameTokens(name).join(' ');
}

export function normStreet(street: string): string {
  return street
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => STREET_ABBR[t] ?? t)
    .join(' ');
}

export function digits(s: string | undefined): string {
  return (s ?? '').replace(/\D/g, '');
}

export function domainOf(url: string | undefined): string {
  if (!url) return '';
  return url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] ?? '';
}

/** Jaro-Winkler similarity, 0..1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatch = new Array<boolean>(a.length).fill(false);
  const bMatch = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(b.length - 1, i + window);
    for (let j = lo; j <= hi; j++) {
      if (bMatch[j] || a[i] !== b[j]) continue;
      aMatch[i] = bMatch[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatch[i]) continue;
    while (!bMatch[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Token-set similarity: each token matched to its most similar counterpart, both directions. */
export function tokenSimilarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const side = (x: string[], y: string[]) => x.reduce((s, t) => s + Math.max(...y.map((u) => jaroWinkler(t, u))), 0) / x.length;
  return (side(a, b) + side(b, a)) / 2;
}
