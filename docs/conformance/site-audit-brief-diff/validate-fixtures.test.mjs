import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConformanceSuite } from './validate-fixtures.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(readFileSync(join(__dirname, 'fixtures.json'), 'utf8'));
const expectations = JSON.parse(readFileSync(join(__dirname, 'schema-expectations.json'), 'utf8'));

test('shipped fixtures.json and schema-expectations.json pass all invariants', () => {
  const result = validateConformanceSuite(fixtures, expectations);
  assert.equal(result.ok, true);
  assert.equal(result.checked_cases, 9);
  assert.equal(result.errors.length, 0);
});

test('rejects non-synthetic origin domains', () => {
  const bad = structuredClone(fixtures);
  bad.cases[0].baseline.origin = 'https://real-customer.com';
  const result = validateConformanceSuite(bad, expectations);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'NON_SYNTHETIC_ORIGIN'));
});

test('rejects missing required coverage case', () => {
  const bad = structuredClone(fixtures);
  bad.cases = bad.cases.filter((c) => c.id !== 'DIFF-NC-004');
  const result = validateConformanceSuite(bad, expectations);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'MISSING_REQUIRED_CASE'));
});

test('rejects mismatched score_delta on ok case', () => {
  const bad = structuredClone(fixtures);
  bad.cases[1].expect.score_delta = 999;
  const result = validateConformanceSuite(bad, expectations);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'SCORE_DELTA_MISMATCH'));
});
