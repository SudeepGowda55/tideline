import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Policy } from '../src/domain/types.ts';
import { Matcher } from '../src/engine/match.ts';
import { nameTokens } from '../src/lib/text.ts';

const policy = (id: string, name: string, city: string, phone: string, website: string): Policy => ({
  id, submissionId: `S-${id}`, broker: 'B', effective: '2025-01-01', expiry: '2026-01-01', emr: 1, paygo: false, estimated: [], depositPremium: 0,
  insured: { name, fein: '12-3456789', street: '120 Industrial Blvd', city, state: 'GA', zip: '30318', phone, website },
});

const m = new Matcher();
m.add(policy('P1', 'Rivera Roofing & Gutters LLC', 'Atlanta', '(404) 555-0101', 'https://www.riveraroofingandgutters.example'));
m.add(policy('P2', 'Bluejay Electric Inc.', 'Savannah', '(912) 555-0199', 'https://www.bluejayelectric.example'));

test('legal suffixes, punctuation and & vs and normalise away', () => {
  assert.deepEqual(nameTokens('RIVERA ROOFING AND GUTTERS, L.L.C.'), ['rivera', 'roofing', 'gutters']);
  assert.deepEqual(nameTokens('Rivera Roofing & Gutters LLC'), ['rivera', 'roofing', 'gutters']);
});

test('a job post with only name and city matches', () => {
  const r = m.match({ name: 'RIVERA ROOFING AND GUTTERS', street: '', city: 'Atlanta', state: 'GA', zip: '' });
  assert.equal(r.status, 'matched');
  assert.equal(r.policyId, 'P1');
});

test('a typo is still matched when the website agrees', () => {
  const r = m.match({ name: 'Rivera Rofing & Gutters', street: '', city: 'Atlanta', state: 'GA', zip: '', website: 'https://www.riveraroofingandgutters.example' });
  assert.equal(r.policyId, 'P1');
  assert.equal(r.status, 'matched');
});

test('a look-alike in another city with another phone is rejected', () => {
  const r = m.match({ name: 'Rivera Roofing Co', street: '55 Elm St', city: 'Marietta', state: 'GA', zip: '30060', phone: '(770) 555-0123' });
  assert.notEqual(r.status, 'matched');
});

test('a conflicting FEIN outweighs a matching name', () => {
  const r = m.match({ name: 'Rivera Roofing & Gutters LLC', fein: '99-0000000', street: '', city: 'Atlanta', state: 'GA', zip: '' });
  assert.notEqual(r.status, 'matched');
});
