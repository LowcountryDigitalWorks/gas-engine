import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { DomscanAdapterConfig } from '../../src/adapters/domscan.js';
import type { WqtAdapterConfig } from '../../src/adapters/wqt.js';
import {
  assembleSiteAuditBriefPackage,
  composeSiteAuditBrief,
  serializeSiteAuditBriefJson,
  SiteAuditBriefError,
  verifiedSiteAuditBriefSnapshot,
  type SiteAuditBriefRequest,
} from '../../src/operator/site-audit-brief.js';
import { renderSiteAuditBriefHtml } from '../../src/operator/site-audit-brief-html.js';
import { createTestTenantContext } from '../support/tenant-authority.js';

const wqtOriginal = JSON.parse(readFileSync('tests/fixtures/wqt-normalized-v1.2.json', 'utf8')) as Record<string, any>;
const dnsOriginal = JSON.parse(readFileSync('tests/fixtures/domscan-dns-security-sidecar.v1.json', 'utf8')) as Record<string, any>;
const agentOriginal = JSON.parse(readFileSync('tests/fixtures/domscan-agent-readiness-sidecar.v1.json', 'utf8')) as Record<string, any>;

const alpha = createTestTenantContext('tenant-alpha');
const beta = createTestTenantContext('tenant-beta');

function bytes(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function wqtFixture(siteId = 'example-site', target = 'https://example.test'): Record<string, any> {
  const value = structuredClone(wqtOriginal);
  value.schemaMinorVersion = 3;
  value.siteId = siteId;
  value.target = target;
  value.sources.lighthouse.requestedUrl = target + '/';
  value.sources.lighthouse.finalUrl = target + '/';
  return value;
}

function dnsFixture(siteId = 'example-site', origin = 'https://example.test'): Record<string, any> {
  const value = structuredClone(dnsOriginal);
  value.siteId = siteId;
  value.origin = origin;
  return value;
}

function agentFixture(siteId = 'example-site', origin = 'https://example.test'): Record<string, any> {
  const value = structuredClone(agentOriginal);
  value.siteId = siteId;
  value.origin = origin;
  value.requestedRootUrl = origin + '/';
  value.finalRootUrl = origin + '/';
  return value;
}

function wqtConfig(
  scope = { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
  expectedSiteId = 'example-site',
  expectedTargetOrigin = 'https://example.test',
): WqtAdapterConfig {
  return {
    scope,
    expectedSiteId,
    expectedTargetOrigin,
    providerConnectionIds: {
      siteone: 'synthetic-siteone-connection',
      lighthouse: 'synthetic-lighthouse-connection',
    },
    timing: {
      observedAt: '2026-10-02T00:05:00.000Z',
      startedAt: '2026-10-02T00:00:00.000Z',
      endedAt: '2026-10-02T00:04:00.000Z',
      collectedAt: '2026-10-02T00:06:00.000Z',
      receivedAt: '2026-10-02T00:07:00.000Z',
    },
    availability: {
      siteone: { state: 'available', reference: 'synthetic-wqt-siteone-artifact' },
      lighthouse: { state: 'available', reference: 'synthetic-wqt-lighthouse-artifact' },
    },
  };
}

function dnsConfig(
  scope = { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
  expectedSiteId = 'example-site',
  expectedOrigin = 'https://example.test',
): DomscanAdapterConfig {
  return {
    scope,
    expectedSiteId,
    expectedOrigin,
    expectedEndpoint: 'dns_security',
    providerConnectionId: 'synthetic-domscan-connection',
    collectedAt: '2026-11-07T12:05:00.000Z',
    receivedAt: '2026-11-07T12:06:00.000Z',
    availability: { state: 'available', reference: 'synthetic-domscan-dns-export' },
  };
}

function agentConfig(
  scope = { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
  expectedSiteId = 'example-site',
  expectedOrigin = 'https://example.test',
): DomscanAdapterConfig {
  return {
    scope: structuredClone(scope),
    expectedSiteId,
    expectedOrigin,
    expectedEndpoint: 'agent_readiness',
    providerConnectionId: 'synthetic-domscan-connection',
    collectedAt: '2026-11-07T12:06:00.000Z',
    receivedAt: '2026-11-07T12:07:00.000Z',
    availability: { state: 'available', reference: 'synthetic-domscan-agent-export' },
  };
}

function request(overrides: Partial<SiteAuditBriefRequest> = {}): SiteAuditBriefRequest {
  return {
    version: 'site-audit-brief.v1',
    scope: { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
    target: 'https://example.test',
    generatedAt: '2026-12-28T18:00:00.000Z',
    wqt: { normalizedBytes: bytes(wqtFixture()), trustedConfig: wqtConfig() },
    domscanDns: { sidecarBytes: bytes(dnsFixture()), trustedConfig: dnsConfig() },
    domscanAgent: { sidecarBytes: bytes(agentFixture()), trustedConfig: agentConfig() },
    selections: [
      { family: 'wqt.siteone', code: 'redirects' },
      { family: 'wqt.lighthouse', code: 'first-contentful-paint' },
      { family: 'domscan.dns_security', code: 'spf' },
    ],
    ...overrides,
  };
}

function expectCode(code: SiteAuditBriefError['code']): (error: unknown) => boolean {
  return (error) => error instanceof SiteAuditBriefError && error.code === code;
}

test('site audit brief JSON is deterministic and binds accepted WQT plus DomScan facts', () => {
  const first = composeSiteAuditBrief(alpha, request());
  const second = composeSiteAuditBrief(alpha, request());
  assert.deepEqual(second, first);
  assert.match(first.id, /^site-audit-brief:[a-f0-9]{64}$/);
  assert.equal(first.classification, 'ldw_internal');
  assert.equal(first.readiness, 'ready');
  assert.equal(first.humanReviewRequired, true);
  assert.equal(first.noAutomaticAction, true);
  assert.deepEqual(first.sources.map((source) => source.family), [
    'wqt.siteone', 'wqt.lighthouse', 'domscan.dns_security', 'domscan.agent_readiness',
  ]);
  assert.ok(first.facts.some((fact) => fact.family === 'wqt.siteone' && fact.code === 'redirects'));
  assert.ok(first.facts.some((fact) => fact.family === 'wqt.lighthouse' && fact.code === 'first-contentful-paint'));
  assert.ok(first.facts.some((fact) => fact.family === 'domscan.dns_security' && fact.code === 'spf'));
  assert.ok(first.facts.some((fact) => fact.family === 'domscan.agent_readiness' && fact.code === 'llms_txt'));
  const redirects = first.facts.find((fact) => fact.code === 'redirects' && fact.kind === 'finding')!;
  assert.equal(redirects.value.state, 'observed');
  assert.ok(redirects.evidence.observationIds.length > 0);
  assert.match(redirects.evidence.collectionId, /^wqt\.collection:|^/);
  const json = serializeSiteAuditBriefJson(first);
  assert.equal(json, serializeSiteAuditBriefJson(second));
  assert.equal(json.endsWith('\n'), true);
  assert.equal(JSON.parse(json).id, first.id);
  assert.equal(first.facts.some((fact) => fact.code === 'agentReadinessScore'), false);
  assert.equal(first.facts.some((fact) => JSON.stringify(fact.value).includes('42')), false);
});

test('Lighthouse zero remains observed and unscored modes stay not_applicable', () => {
  const value = wqtFixture();
  value.sources.lighthouse.observations[0].score = 0;
  value.sources.lighthouse.observations[1].score = 0;
  value.sources.lighthouse.observations[1].scoreDisplayMode = 'manual';
  value.observations = [...value.sources.siteone.observations, ...value.sources.lighthouse.observations]
    .sort((a: any, b: any) => (a.source + ':' + a.code).localeCompare(b.source + ':' + b.code));
  const brief = composeSiteAuditBrief(alpha, request({
    wqt: { normalizedBytes: bytes(value), trustedConfig: wqtConfig() },
  }));
  const title = brief.facts.find((fact) => fact.family === 'wqt.lighthouse' && fact.code === 'document-title')!;
  const paint = brief.facts.find((fact) => fact.family === 'wqt.lighthouse' && fact.code === 'first-contentful-paint')!;
  assert.deepEqual(title.value, { state: 'observed', value: { type: 'number', value: 0 } });
  assert.equal(paint.value.state, 'not_applicable');
});

test('DomScan not_detected stays unknown and is never coerced to absence or zero', () => {
  const brief = composeSiteAuditBrief(alpha, request());
  const llms = brief.facts.find((fact) => fact.family === 'domscan.agent_readiness' && fact.code === 'llms_txt')!;
  assert.equal(llms.classification, 'not_detected');
  assert.equal(llms.value.state, 'unknown');
  const missing = brief.facts.find((fact) => fact.family === 'domscan.dns_security' && fact.code === 'mta_sts')!;
  assert.equal(missing.classification, 'not_detected');
  assert.equal(missing.value.state, 'unknown');
  const absent = brief.facts.find((fact) => fact.family === 'domscan.dns_security' && fact.code === 'dnssec')!;
  assert.deepEqual(absent.value, { state: 'observed', value: { type: 'text', value: 'absent' } });
});

test('omitted DomScan sources stay not_supplied and do not invent checks', () => {
  const omitted = request({
    selections: [{ family: 'wqt.siteone', code: 'redirects' }],
  });
  const brief = composeSiteAuditBrief(alpha, {
    version: omitted.version,
    scope: omitted.scope,
    target: omitted.target,
    generatedAt: omitted.generatedAt,
    wqt: omitted.wqt,
    selections: omitted.selections,
  });
  assert.equal(brief.readiness, 'limited');
  assert.equal(brief.sources.find((source) => source.family === 'domscan.dns_security')!.state, 'not_supplied');
  assert.equal(brief.sources.find((source) => source.family === 'domscan.dns_security')!.observationCount, null);
  assert.equal(brief.facts.some((fact) => fact.family.startsWith('domscan.')), false);
  assert.ok(brief.missingness.some((item) => item.includes('dns_security sidecar was not supplied')));
});

test('unavailable WQT source keeps unverified counts and rejects selection', () => {
  const config = wqtConfig();
  const unavailable: WqtAdapterConfig = {
    ...config,
    availability: {
      ...config.availability,
      lighthouse: { state: 'unavailable', reason: 'Synthetic scanner blocked; no verified Lighthouse artifact.' },
    },
  };
  const brief = composeSiteAuditBrief(alpha, request({
    wqt: { normalizedBytes: bytes(wqtFixture()), trustedConfig: unavailable },
    selections: [{ family: 'wqt.siteone', code: 'redirects' }],
  }));
  const lighthouse = brief.sources.find((source) => source.family === 'wqt.lighthouse')!;
  assert.equal(lighthouse.state, 'unavailable');
  assert.equal(lighthouse.observationCount, null);
  assert.equal(brief.facts.some((fact) => fact.family === 'wqt.lighthouse'), false);
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      wqt: { normalizedBytes: bytes(wqtFixture()), trustedConfig: unavailable },
      selections: [{ family: 'wqt.lighthouse', code: 'first-contentful-paint' }],
    })),
    expectCode('unavailable_selection'),
  );
});

test('tenant, site, revision, and origin mismatches fail closed', () => {
  assert.throws(() => composeSiteAuditBrief(beta, request()), expectCode('scope_mismatch'));
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      scope: { tenantId: 'tenant-alpha', siteId: 'site-beta', siteScopeRevisionId: 'synthetic-scope-alpha-r1' },
    })),
    expectCode('scope_mismatch'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      wqt: {
        normalizedBytes: bytes(wqtFixture()),
        trustedConfig: wqtConfig(
          { tenantId: 'tenant-alpha', siteId: 'site-alpha', siteScopeRevisionId: 'synthetic-scope-alpha-r2' },
        ),
      },
    })),
    expectCode('scope_mismatch'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({ target: 'https://other.example' })),
    expectCode('target_mismatch'),
  );
  assert.throws(
    () => composeSiteAuditBrief({} as typeof alpha, request()),
    /trusted TenantContext/,
  );
});

test('human selections reject unknown, duplicate, extra keys, and more than three items', () => {
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      selections: [{ family: 'wqt.lighthouse', code: 'missing-audit' }],
    })),
    expectCode('unknown_selection'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      selections: [
        { family: 'wqt.siteone', code: 'redirects' },
        { family: 'wqt.siteone', code: 'redirects' },
      ],
    })),
    expectCode('invalid_input'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, {
      ...request(),
      selections: [{ family: 'wqt.siteone', code: 'redirects', priority: 1 }],
    }),
    expectCode('invalid_input'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      selections: [
        { family: 'wqt.siteone', code: 'redirects' },
        { family: 'wqt.lighthouse', code: 'first-contentful-paint' },
        { family: 'domscan.dns_security', code: 'spf' },
        { family: 'domscan.agent_readiness', code: 'llms_txt' },
      ],
    })),
    expectCode('invalid_input'),
  );
});

test('same-code SiteOne variants make family/code selection ambiguous', () => {
  const value = wqtFixture();
  const first = value.sources.siteone.observations.find((item: any) => item.code === 'redirects');
  value.sources.siteone.observations.push({
    ...structuredClone(first),
    message: first.message + ' distinct synthetic variant',
  });
  value.observations = [...value.sources.siteone.observations, ...value.sources.lighthouse.observations]
    .sort((a: any, b: any) => (a.source + ':' + a.code).localeCompare(b.source + ':' + b.code));
  assert.throws(
    () => composeSiteAuditBrief(alpha, request({
      wqt: { normalizedBytes: bytes(value), trustedConfig: wqtConfig() },
      selections: [{ family: 'wqt.siteone', code: 'redirects' }],
    })),
    expectCode('ambiguous_selection'),
  );
});

test('forged, cloned, and mutated briefs are not serialization or HTML authority', () => {
  const brief = composeSiteAuditBrief(alpha, request());
  const html = renderSiteAuditBriefHtml(brief);
  assert.match(html, /LDW INTERNAL REVIEW — NOT APPROVED FOR CUSTOMER DELIVERY/);
  assert.match(html, /script-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /<script\b/i);
  const clone = structuredClone(brief);
  assert.throws(() => serializeSiteAuditBriefJson(clone), expectCode('invalid_output'));
  assert.throws(() => renderSiteAuditBriefHtml(clone), expectCode('invalid_output'));
  (brief as { id: string }).id = 'site-audit-brief:' + 'c'.repeat(64);
  const verified = verifiedSiteAuditBriefSnapshot(brief);
  assert.notEqual(verified.id, brief.id);
  assert.equal(serializeSiteAuditBriefJson(brief).includes(verified.id), true);
});

test('hostile source text is escaped in internal HTML', () => {
  const value = wqtFixture();
  value.sources.lighthouse.observations[0].title = '</td><script>alert(1)</script>';
  value.observations = [...value.sources.siteone.observations, ...value.sources.lighthouse.observations]
    .sort((a: any, b: any) => (a.source + ':' + a.code).localeCompare(b.source + ':' + b.code));
  const brief = composeSiteAuditBrief(alpha, request({
    wqt: { normalizedBytes: bytes(value), trustedConfig: wqtConfig() },
    selections: [{ family: 'wqt.lighthouse', code: 'document-title' }],
  }));
  const html = renderSiteAuditBriefHtml(brief);
  assert.equal(html.toLowerCase().includes('<script'), false);
});

test('internal package hashes exact JSON and HTML bytes', () => {
  const brief = composeSiteAuditBrief(alpha, request());
  const html = renderSiteAuditBriefHtml(brief);
  const pack = assembleSiteAuditBriefPackage(brief, html);
  assert.deepEqual(pack.files.map((file) => file.filename), [
    'site-audit-brief.json', 'site-audit-brief.html', 'package-manifest.json',
  ]);
  for (const file of pack.files) {
    assert.equal(file.classification, 'ldw_internal');
    assert.equal(file.byteCount, Buffer.byteLength(file.content, 'utf8'));
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
  const again = assembleSiteAuditBriefPackage(composeSiteAuditBrief(alpha, request()), renderSiteAuditBriefHtml(composeSiteAuditBrief(alpha, request())));
  assert.equal(again.manifestJson, pack.manifestJson);
});

test('LDW dogfood-shaped site-003 brief uses synthetic evidence only', () => {
  const scope = {
    tenantId: 'tenant-ldw',
    siteId: 'site-003',
    siteScopeRevisionId: 'ldw-site-003-r1',
  };
  const target = 'https://lowcountrydigitalworks.com';
  const context = createTestTenantContext('tenant-ldw');
  const brief = composeSiteAuditBrief(context, {
    version: 'site-audit-brief.v1',
    scope,
    target,
    generatedAt: '2026-12-28T18:00:00.000Z',
    wqt: {
      normalizedBytes: bytes(wqtFixture('site-003', target)),
      trustedConfig: wqtConfig(scope, 'site-003', target),
    },
    domscanDns: {
      sidecarBytes: bytes(dnsFixture('site-003', target)),
      trustedConfig: dnsConfig(scope, 'site-003', target),
    },
    domscanAgent: {
      sidecarBytes: bytes(agentFixture('site-003', target)),
      trustedConfig: agentConfig(scope, 'site-003', target),
    },
    selections: [
      { family: 'wqt.siteone', code: 'redirects' },
      { family: 'domscan.agent_readiness', code: 'llms_txt' },
    ],
  });
  assert.equal(brief.scope.siteId, 'site-003');
  assert.equal(brief.target, target);
  assert.equal(brief.readiness, 'ready');
  const pack = assembleSiteAuditBriefPackage(brief, renderSiteAuditBriefHtml(brief));
  const packaged = JSON.parse(pack.files[0]!.content) as {
    scope: { siteId: string };
    target: string;
  };
  assert.equal(packaged.scope.siteId, 'site-003');
  assert.equal(packaged.target, 'https://lowcountrydigitalworks.com');
  assert.doesNotMatch(pack.files[0]!.content, /customer evidence|api[_-]?key/i);
});

test('proxy, unknown fields, and empty source sets fail closed', () => {
  assert.throws(
    () => composeSiteAuditBrief(alpha, new Proxy(request(), {})),
    expectCode('invalid_input'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, { ...request(), extra: true }),
    expectCode('invalid_input'),
  );
  assert.throws(
    () => composeSiteAuditBrief(alpha, {
      version: 'site-audit-brief.v1',
      scope: request().scope,
      target: request().target,
      generatedAt: request().generatedAt,
    }),
    expectCode('not_ready'),
  );
});
