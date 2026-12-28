import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  adaptDecloakScanEvidence,
  DecloakAdapterError,
  MAX_DECLOAK_INPUT_BYTES,
  NULL_DECLOAK_SEVERITY_COUNTS,
  validateDecloakWindow,
  type DecloakAdapterConfig,
} from '../../src/adapters/decloak.js';

type MutableJson = Record<string, any>;

const fixture = JSON.parse(
  readFileSync('tests/fixtures/decloak-scan-evidence.v1.json', 'utf8'),
) as MutableJson;

function bytes(value: unknown, pretty = false): Uint8Array {
  return Buffer.from(JSON.stringify(value, null, pretty ? 2 : undefined), 'utf8');
}

function config(
  overrides: Partial<DecloakAdapterConfig> = {},
): DecloakAdapterConfig {
  return {
    scope: { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
    expectedSiteId: 'example-site',
    expectedOrigin: 'https://example.test',
    expectedScanId: 'synthetic-decloak-scan-001',
    providerConnectionId: 'synthetic-decloak-connection',
    collectedAt: '2026-12-20T12:02:00.000Z',
    receivedAt: '2026-12-20T12:03:00.000Z',
    availability: { state: 'available', reference: 'synthetic-decloak-export' },
    ...overrides,
  };
}

function expectCode(code: DecloakAdapterError['code']): (error: unknown) => boolean {
  return (error) => error instanceof DecloakAdapterError && error.code === code;
}

test('Decloak scan evidence adapts score, grade, observed-zero counts, and HSTS summaries', () => {
  const result = adaptDecloakScanEvidence(bytes(fixture), config());
  const window = validateDecloakWindow(result);
  assert.equal(window.providerId, 'decloak');
  assert.equal(window.scanId, 'synthetic-decloak-scan-001');
  assert.equal(window.origin, 'https://example.test');
  assert.equal(window.score, 81);
  assert.equal(window.grade, 'B');
  assert.deepEqual(window.severityCounts, {
    critical: 0, high: 0, medium: 1, low: 1, info: 2,
  });
  assert.equal(window.findingsComplete, true);
  assert.equal(window.findingCount, 5);
  const hsts = window.summaries.find((item) => item.checkId === 'l1.hsts-max-age');
  assert.ok(hsts);
  assert.equal(hsts.title, 'HSTS max-age is too short');
  assert.equal(hsts.occurrenceCount, 2);
  assert.equal(hsts.evidenceExcerpt, 'max-age=15552000');
  assert.equal(hsts.samplePageUrl, 'https://example.test/');
  assert.equal(window.summaries[0]?.severity, 'medium');
  assert.equal(window.provenance.scanRef.startsWith('decloak.scan:'), true);
  assert.equal(window.provenance.findingsRef.startsWith('decloak.findings:'), true);
  assert.equal(window.provenance.collectionRef.startsWith('decloak.collection:'), true);
});

test('JSON whitespace does not change semantic provenance identity', () => {
  const compact = adaptDecloakScanEvidence(bytes(fixture), config());
  const pretty = adaptDecloakScanEvidence(bytes(fixture, true), config());
  assert.notEqual(compact.inputSha256, pretty.inputSha256);
  assert.equal(compact.provenance.scanRef, pretty.provenance.scanRef);
  assert.equal(compact.provenance.findingsRef, pretty.provenance.findingsRef);
});

test('omitted score, grade, and findingCounts stay null rather than fabricated zeros', () => {
  const value = structuredClone(fixture);
  delete value.scan.score;
  delete value.scan.grade;
  delete value.scan.findingCounts;
  const result = adaptDecloakScanEvidence(bytes(value), config());
  assert.equal(result.score, null);
  assert.equal(result.grade, null);
  assert.deepEqual(result.severityCounts, NULL_DECLOAK_SEVERITY_COUNTS);
});

test('null score and counts stay null and observed zero remains zero', () => {
  const value = structuredClone(fixture);
  value.scan.score = null;
  value.scan.grade = null;
  value.scan.findingCounts = null;
  const missing = adaptDecloakScanEvidence(bytes(value), config());
  assert.equal(missing.score, null);
  assert.deepEqual(missing.severityCounts, NULL_DECLOAK_SEVERITY_COUNTS);

  const zero = structuredClone(fixture);
  zero.scan.score = 0;
  zero.scan.findingCounts.critical = 0;
  const observed = adaptDecloakScanEvidence(bytes(zero), config());
  assert.equal(observed.score, 0);
  assert.equal(observed.severityCounts.critical, 0);
});

test('site, origin, scan ID, and finding page URL mismatches fail closed', () => {
  assert.throws(
    () => adaptDecloakScanEvidence(bytes(fixture), config({ expectedSiteId: 'other-site' })),
    expectCode('configuration_mismatch'),
  );
  assert.throws(
    () => adaptDecloakScanEvidence(bytes(fixture), config({ expectedOrigin: 'https://other.example' })),
    expectCode('configuration_mismatch'),
  );
  assert.throws(
    () => adaptDecloakScanEvidence(bytes(fixture), config({ expectedScanId: 'synthetic-decloak-scan-999' })),
    expectCode('configuration_mismatch'),
  );
  const value = structuredClone(fixture);
  value.findings[0].pageUrl = 'https://other.example/';
  assert.throws(
    () => adaptDecloakScanEvidence(bytes(value), config()),
    expectCode('configuration_mismatch'),
  );
});

test('share links, incomplete scans, unknown fields, and oversized input fail closed', () => {
  const shared = structuredClone(fixture);
  shared.shareUrl = 'https://share.example.test/report';
  assert.throws(() => adaptDecloakScanEvidence(bytes(shared), config()), expectCode('invalid_source'));

  const running = structuredClone(fixture);
  running.scan.status = 'running';
  assert.throws(() => adaptDecloakScanEvidence(bytes(running), config()), expectCode('invalid_source'));

  const extra = structuredClone(fixture);
  extra.unexpected = true;
  assert.throws(() => adaptDecloakScanEvidence(bytes(extra), config()), expectCode('invalid_source'));

  const oversized = Buffer.alloc(MAX_DECLOAK_INPUT_BYTES + 1, 0x61);
  assert.throws(() => adaptDecloakScanEvidence(oversized, config()), expectCode('input_too_large'));
});

test('cloned or mutated windows are not validation authority', () => {
  const result = adaptDecloakScanEvidence(bytes(fixture), config());
  const clone = structuredClone(result);
  assert.throws(() => validateDecloakWindow(clone), expectCode('invalid_output'));
  (result as { score: number | null }).score = 1;
  const verified = validateDecloakWindow(result);
  assert.equal(verified.score, 81);
});

test('LDW dogfood-shaped synthetic Decloak evidence stays on the trusted origin', () => {
  const value = structuredClone(fixture);
  value.siteId = 'site-003';
  value.origin = 'https://lowcountrydigitalworks.com';
  value.scan.url = 'https://lowcountrydigitalworks.com';
  for (const finding of value.findings) {
    if (typeof finding.pageUrl === 'string') {
      finding.pageUrl = finding.pageUrl.replace('https://example.test', 'https://lowcountrydigitalworks.com');
    }
    if (typeof finding.location === 'string' && URL.canParse(finding.location) && new URL(finding.location).origin === 'https://example.test') {
      finding.location = 'https://lowcountrydigitalworks.com' + finding.location.slice('https://example.test'.length);
    }
  }
  const result = adaptDecloakScanEvidence(bytes(value), config({
    scope: { tenantId: 'tenant-ldw', siteId: 'site-003', siteScopeRevisionId: 'ldw-site-003-r1' },
    expectedSiteId: 'site-003',
    expectedOrigin: 'https://lowcountrydigitalworks.com',
  }));
  assert.equal(result.siteId, 'site-003');
  assert.equal(result.origin, 'https://lowcountrydigitalworks.com');
  assert.equal(result.scanUrl, 'https://lowcountrydigitalworks.com');
});
