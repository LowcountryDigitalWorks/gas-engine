import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  composeSiteAuditAnnex,
  MAX_SITE_AUDIT_SELECTIONS,
  type SiteAuditSelection,
} from '../../src/operator/site-audit-annex.js';
import { renderCustomerServiceReportHtml } from '../../src/operator/customer-report-html.js';
import type { CustomerServiceReport } from '../../src/operator/customer-report.js';
import {
  adaptWqtNormalizedEvidence,
  WqtAdapterError,
  type WqtAdapterConfig,
} from '../../src/adapters/wqt.js';

const original = JSON.parse(readFileSync('tests/fixtures/wqt-normalized-v1.2.json', 'utf8')) as Record<string, any>;

const config: WqtAdapterConfig = {
  scope: {
    tenantId: 'tenant-alpha',
    siteId: 'site-alpha',
    siteScopeRevisionId: 'synthetic-scope-alpha-r1',
  },
  expectedSiteId: 'example-site',
  expectedTargetOrigin: 'https://example.test',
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

const report: CustomerServiceReport = {
  version: '0.17.0',
  id: 'customer-report:' + 'a'.repeat(64),
  title: 'Synthetic source review — internal only',
  createdAt: '2026-10-02T01:00:00.000Z',
  context: { siteId: 'site-alpha', target: 'https://example.test', periods: [] },
  executiveSummary: 'Human-authored synthetic summary',
  readiness: [],
  limitations: [],
  observedChanges: [],
  focusItems: [],
  nextReview: 'Human review before any delivery',
  sourceNotes: [],
};

function fixture(): Record<string, any> {
  const value = structuredClone(original);
  value.schemaMinorVersion = 3;
  return value;
}
function bytes(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value), 'utf8');
}
function refold(value: Record<string, any>): void {
  value.observations = [...value.sources.siteone.observations, ...value.sources.lighthouse.observations]
    .sort((a: any, b: any) => {
      const x = a.source + ':' + a.code;
      const y = b.source + ':' + b.code;
      return x < y ? -1 : x > y ? 1 : 0;
    });
}
const select: readonly SiteAuditSelection[] = [
  { provider: 'siteone', code: 'redirects' },
  { provider: 'lighthouse', code: 'first-contentful-paint' },
];

test('internal site audit annex uses accepted WQT validation, exact source byte hash and manual selection only', () => {
  const value = fixture();
  const a = composeSiteAuditAnnex(report, bytes(value), config, select);
  const b = composeSiteAuditAnnex(report, bytes(value), config, select);
  assert.deepEqual(b, a);
  assert.match(a.id, /^site-audit-annex:[a-f0-9]{64}$/);
  assert.match(a.inputSha256, /^[a-f0-9]{64}$/);
  assert.equal(a.reportId, report.id);
  assert.equal(a.siteId, 'site-alpha');
  assert.equal(a.target, 'https://example.test');
  assert.equal(a.wqtSiteId, 'example-site');
  assert.equal(a.observedAt, config.timing.observedAt);
  assert.deepEqual(a.sources.map((item) => item.provider), ['siteone', 'lighthouse']);
  assert.deepEqual(a.selected.map((item) => item.code), ['redirects', 'first-contentful-paint']);
  assert.equal(a.selected[0]!.sourceStatus, 'NOTICE');
  assert.deepEqual(a.selected[0]!.sourceFacts, [
    { id: 'redirect-count', valueType: 'number', value: 1, unit: 'count' },
  ]);
  assert.equal(a.selected[1]!.sourceMode, 'numeric');
  assert.equal(a.selected[1]!.sourceScore, 0.5);
  assert.equal(a.selected[1]!.sourceDisplay, '1.2 s');

  const html = renderCustomerServiceReportHtml(report, a);
  assert.match(html, /Internal technical site audit evidence annex/);
  assert.match(html, /not approved for customer delivery/);
  assert.match(html, /source-native/i);
  assert.match(html, /first-contentful-paint/);
  assert.match(html, /redirect-count=1 count/);
  assert.match(html, /script-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /<script\b/i);
});

test('existing report HTML remains byte-identical when the optional annex is not supplied', () => {
  const a = renderCustomerServiceReportHtml(report);
  const b = renderCustomerServiceReportHtml(report, undefined);
  assert.equal(a, b);
  assert.equal(a.includes('site-audit'), false);
  const empty = composeSiteAuditAnnex(report, bytes(fixture()), config, []);
  assert.deepEqual(empty.selected, []);
  assert.match(renderCustomerServiceReportHtml(report, empty), /No technical observations were selected/);
});

test('Lighthouse numeric score zero is distinct from unscored manual zero and null', () => {
  const value = fixture();
  value.sources.lighthouse.observations[0].score = 0;
  value.sources.lighthouse.observations[1].score = 0;
  value.sources.lighthouse.observations[1].scoreDisplayMode = 'manual';
  refold(value);
  const annex = composeSiteAuditAnnex(report, bytes(value), config, [
    { provider: 'lighthouse', code: 'document-title' },
    { provider: 'lighthouse', code: 'first-contentful-paint' },
  ]);
  assert.equal(annex.selected[0]!.sourceScore, 0);
  assert.equal(annex.selected[1]!.sourceScore, null);
  const html = renderCustomerServiceReportHtml(report, annex);
  assert.match(html, /n\/a — unscored \/ unavailable/);
  assert.doesNotMatch(html, /universal health|automated priority/i);
});

test('notApplicable/missing source times are preserved as unscored/unknown, not passes', () => {
  const value = fixture();
  value.sources.siteone.executedAt = null;
  value.sources.lighthouse.fetchTime = null;
  value.sources.lighthouse.observations[0].scoreDisplayMode = 'notApplicable';
  value.sources.lighthouse.observations[0].score = null;
  refold(value);
  const annex = composeSiteAuditAnnex(report, bytes(value), config, [
    { provider: 'lighthouse', code: 'document-title' },
  ]);
  assert.equal(annex.sources[0]!.reportedAt, null);
  assert.equal(annex.sources[1]!.reportedAt, null);
  assert.equal(annex.selected[0]!.sourceScore, null);
  assert.match(renderCustomerServiceReportHtml(report, annex), /not supplied/);
});

test('adversarial WQT source title is bounded and HTML-escaped in the existing CSP report', () => {
  const value = fixture();
  const hostile = '</td><ScRiPt>alert(1)</ScRiPt><img src=x onerror=alert(1)>'.repeat(20);
  value.sources.lighthouse.observations[0].title = hostile;
  refold(value);
  const annex = composeSiteAuditAnnex(report, bytes(value), config, [
    { provider: 'lighthouse', code: 'document-title' },
  ]);
  assert.ok((annex.selected[0]!.sourceText?.length ?? 0) <= 241);
  const html = renderCustomerServiceReportHtml(report, annex);
  assert.ok(html.includes('&lt;ScRiPt&gt;'));
  assert.equal(html.toLowerCase().includes('<script'), false);
  assert.equal(html.toLowerCase().includes('<img '), false);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'none'/);
});

test('report site and origin must match separately issued trusted WQT authority', () => {
  assert.throws(
    () => composeSiteAuditAnnex(
      { ...report, context: { ...report.context, siteId: 'site-beta' } },
      bytes(fixture()), config, select),
    /scope/,
  );
  assert.throws(
    () => composeSiteAuditAnnex(
      { ...report, context: { ...report.context, target: 'https://wrong.example' } },
      bytes(fixture()), config, select),
    /scope/,
  );
  const bad = fixture();
  bad.siteId = 'other-site';
  assert.throws(() => composeSiteAuditAnnex(report, bytes(bad), config, select),
    (error: unknown) => error instanceof WqtAdapterError && error.code === 'configuration_mismatch');
});

test('exact human selections reject unknown, duplicate, extra keys and >3 without automatic priorities', () => {
  assert.equal(MAX_SITE_AUDIT_SELECTIONS, 3);
  const value = bytes(fixture());
  for (const selections of [
    [...select, select[0]!],
    [...select, { provider: 'lighthouse', code: 'document-title' }, select[0]!],
    [{ provider: 'lighthouse', code: 'missing-audit' }],
    [{ provider: 'siteone', code: 'redirects', priority: 1 }],
  ]) {
    assert.throws(() => composeSiteAuditAnnex(report, value, config, selections as any));
  }
  assert.equal(composeSiteAuditAnnex(report, value, config, select).selected.length, 2);
});

test('unavailable WQT provider cannot be promoted to observed audit evidence', () => {
  const unavailable: WqtAdapterConfig = {
    ...config,
    availability: { ...config.availability, lighthouse: { state: 'unavailable', reason: 'synthetic-missing-source' } },
  };
  assert.throws(() => composeSiteAuditAnnex(report, bytes(fixture()), unavailable, select), /unavailable/);
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), unavailable, [
    { provider: 'siteone', code: 'redirects' },
  ]);
  assert.equal(annex.sources[1]!.availability, 'unavailable');
  assert.equal(annex.sources[1]!.observationCount, null);
  assert.match(renderCustomerServiceReportHtml(report, annex), /not verified/);
  assert.equal(annex.selected.length, 1);
});

test('malformed, blocked, old or tampered evidence fails closed; altered original bytes change annex identity', () => {
  const data = fixture();
  const first = composeSiteAuditAnnex(report, bytes(data), config, select);
  data.sources.siteone.observations[0].message += ' synthetic change';
  refold(data);
  const second = composeSiteAuditAnnex(report, bytes(data), config, select);
  assert.notEqual(second.inputSha256, first.inputSha256);
  assert.notEqual(second.id, first.id);

  const old = fixture();
  old.schemaMinorVersion = 2;
  assert.throws(() => composeSiteAuditAnnex(report, bytes(old), config, select), /minor3/);
  assert.throws(() => composeSiteAuditAnnex(report, Buffer.from('{"status":403}'), config, select),
    (error: unknown) => error instanceof WqtAdapterError);
  assert.throws(() => composeSiteAuditAnnex(report, Buffer.from('malformed JSON'), config, select),
    (error: unknown) => error instanceof WqtAdapterError);
});

test('rendered evidence uses only private verified snapshot after caller mutation and valid-format forged hash', () => {
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), config, select);
  const before = renderCustomerServiceReportHtml(report, annex);
  const privateCopy = structuredClone(annex);

  // Ordinary TypeScript readonly is not an execution-time integrity check.
  // A caller can mutate the returned object, but cannot alter the private original evidence.
  const mutable = annex as any;
  mutable.inputSha256 = 'b'.repeat(64); // Syntactically valid, but not the WQT source bytes.
  mutable.id = 'site-audit-annex:' + 'c'.repeat(64); // Syntactically valid counterfeit ID.
  mutable.selected[0].sourceText = 'MUTATED_EVIDENCE_NOT_IN_SOURCE';
  mutable.selected[0].sourceStatus = 'FAKE_HEALTHY';
  mutable.selected[0].sourceFacts[0].value = 999999;
  mutable.selected[1].sourceScore = 1;
  mutable.sources[0].observationCount = 0;
  mutable.limitations[0] = 'CUSTOMER_APPROVED_FAKE';
  mutable.selected.push({
    provider: 'lighthouse', code: 'invented', sourceStatus: null,
    sourceText: 'forged', sourceMode: 'binary', sourceScore: 1,
    sourceDisplay: null, sourceFacts: [],
  });
  const after = renderCustomerServiceReportHtml(report, annex);
  assert.equal(after, before, 'renderer uses the original trusted source snapshot, never mutated objects');
  for (const malicious of [
    'MUTATED_EVIDENCE_NOT_IN_SOURCE', 'FAKE_HEALTHY', '999999',
    'CUSTOMER_APPROVED_FAKE', 'invented',
    'b'.repeat(64), 'c'.repeat(64),
  ]) {
    assert.equal(after.includes(malicious), false, 'forged source fields must not be displayed');
  }
  assert.match(after, /redirect-count=1 count/);
  assert.match(after, /Source score 0–1/);
  // Clones, JSON roundtrips and objects containing a legitimate-looking annex ID
  // cannot acquire display authority without recomposition from original source bytes.
  assert.throws(() => renderCustomerServiceReportHtml(report, privateCopy), /verified local composition/);
  assert.throws(() => renderCustomerServiceReportHtml(report, {
    ...privateCopy, inputSha256: 'a'.repeat(64),
  }), /verified local composition/);
  assert.throws(() => renderCustomerServiceReportHtml(report,
    JSON.parse(JSON.stringify(privateCopy)) as typeof annex), /verified local composition/);
});

test('private snapshot cannot be changed indirectly through returned deep nested arrays', () => {
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), config, select);
  const first = renderCustomerServiceReportHtml(report, annex);
  const mutable = annex as any;
  mutable.sources.splice(0, 2);
  mutable.selected[0].sourceFacts.splice(0, 1);
  mutable.selected.splice(0, 2);
  assert.equal(renderCustomerServiceReportHtml(report, annex), first);
});

test('HTML renderer refuses an annex for another report, even with matching site and target', () => {
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), config, select);
  assert.throws(
    () => renderCustomerServiceReportHtml({ ...report, id: 'customer-report:' + 'b'.repeat(64) }, annex),
    /not bound/,
  );
  assert.throws(
    () => renderCustomerServiceReportHtml(report, { ...annex, inputSha256: 'bad' }),
    /verified local composition/,
  );
});


test('trusted unavailable/expired/deleted WQT source reasons appear, never inferred from source scores', () => {
  const states = [
    { state: 'unavailable' as const, reason: 'Synthetic scanner root HTTP 403; no scan proof' },
    { state: 'expired' as const, reason: 'Synthetic source retention window ended' },
    { state: 'deleted' as const, reason: 'Synthetic source artifact no longer available' },
  ];
  for (const availability of states) {
    const scopedConfig: WqtAdapterConfig = {
      ...config,
      availability: { ...config.availability, siteone: availability },
    };
    const annex = composeSiteAuditAnnex(report, bytes(fixture()), scopedConfig, [
      { provider: 'lighthouse', code: 'first-contentful-paint' },
    ]);
    const siteone = annex.sources.find((source) => source.provider === 'siteone')!;
    assert.equal(siteone.availability, availability.state);
    assert.equal(siteone.limitation, availability.reason);
    assert.equal(siteone.observationCount, null);
    assert.equal(annex.selected.length, 1);
    const html = renderCustomerServiceReportHtml(report, annex);
    assert.match(html, /Trusted limitation/);
    assert.ok(html.includes(availability.reason));
    assert.match(html, /not verified/);
    assert.doesNotMatch(html, /siteone[^<]*healthy/i);
  }
});

test('bounded trusted unavailable reason is HTML-escaped and private snapshot resists caller edits', () => {
  const hostile = '<ScRiPt>alert("fake")</ScRiPt> '.repeat(14);
  assert.ok(hostile.length > 240 && hostile.length < 512);
  const scopedConfig: WqtAdapterConfig = {
    ...config,
    availability: {
      ...config.availability,
      lighthouse: { state: 'unavailable', reason: hostile },
    },
  };
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), scopedConfig, [
    { provider: 'siteone', code: 'redirects' },
  ]);
  const source = annex.sources.find((item) => item.provider === 'lighthouse')!;
  assert.equal(source.observationCount, null);
  assert.ok(source.limitation !== null);
  assert.ok(source.limitation.length <= 241);
  assert.equal(source.limitation.endsWith('…'), true);
  const before = renderCustomerServiceReportHtml(report, annex);
  assert.match(before, /&lt;ScRiPt&gt;alert\(&quot;fake&quot;\)&lt;\/ScRiPt&gt;/);
  assert.doesNotMatch(before, /<ScRiPt>/i);
  const mutable = annex as any;
  mutable.sources[1].limitation = 'FORGED_HEALTHY_SOURCE';
  assert.equal(renderCustomerServiceReportHtml(report, annex), before);
  assert.equal(before.includes('FORGED_HEALTHY_SOURCE'), false);
  assert.throws(() => renderCustomerServiceReportHtml(report, structuredClone(annex)), /verified local composition/);
});

test('available WQT source has no invented limitation and report can omit optional annex', () => {
  const annex = composeSiteAuditAnnex(report, bytes(fixture()), config, []);
  assert.deepEqual(annex.sources.map((source) => source.limitation), [null, null]);
  const html = renderCustomerServiceReportHtml(report, annex);
  assert.match(html, /Trusted limitation/);
  assert.match(html, /not supplied/);
  assert.equal(renderCustomerServiceReportHtml(report), renderCustomerServiceReportHtml(report, undefined));
});

test('valid supplementary characters at the display excerpt boundary remain canonical', () => {
  const value = fixture();
  const boundary = 'x'.repeat(239) + '😀' + ' tail';
  const expected = 'x'.repeat(239) + '…';
  const redirects = value.sources.siteone.observations.find((item: any) => item.code === 'redirects');
  const audit = value.sources.lighthouse.observations.find((item: any) => item.code === 'first-contentful-paint');
  redirects.message = boundary;
  redirects.facts.push({ id: 'synthetic-text', valueType: 'text', value: boundary });
  audit.title = boundary;
  audit.displayValue = boundary;
  refold(value);
  const input = bytes(value);
  const accepted = adaptWqtNormalizedEvidence(input, config);
  const annex = composeSiteAuditAnnex(report, input, config, select);
  assert.equal(annex.inputSha256, accepted.inputSha256);
  assert.equal(annex.selected[0]!.sourceText, expected);
  assert.equal(annex.selected[0]!.sourceFacts.find((fact) => fact.id === 'synthetic-text')!.value, expected);
  assert.equal(annex.selected[1]!.sourceText, expected);
  assert.equal(annex.selected[1]!.sourceDisplay, expected);
  assert.deepEqual(composeSiteAuditAnnex(report, input, config, select), annex);
  assert.match(renderCustomerServiceReportHtml(report, annex), /…/);
});
test('same-code accepted SiteOne variants require an unambiguous human selection in either order', () => {
  for (const reversed of [false, true]) {
    const value = fixture();
    const first = value.sources.siteone.observations.find((item: any) => item.code === 'redirects');
    const variant = { ...structuredClone(first), message: first.message + ' distinct synthetic variant' };
    value.sources.siteone.observations.push(variant);
    if (reversed) value.sources.siteone.observations.reverse();
    refold(value);
    const input = bytes(value);
    assert.doesNotThrow(() => adaptWqtNormalizedEvidence(input, config));
    assert.throws(() => composeSiteAuditAnnex(report, input, config, select), /selection is ambiguous/);
    const unique = composeSiteAuditAnnex(report, input, config, [select[1]!]);
    assert.equal(unique.selected[0]!.code, 'first-contentful-paint');
  }
});

test('excerpt controls preserve full characters and trusted reason semantics', () => {
  const auditSelection = [select[1]!];
  for (const [input, expected] of [
    ['A'.repeat(240), 'A'.repeat(240)],
    ['A'.repeat(238) + '😀', 'A'.repeat(238) + '😀'],
    ['A'.repeat(238) + '😀Z', 'A'.repeat(238) + '😀…'],
    ['A'.repeat(241), 'A'.repeat(240) + '…'],
  ]) {
    const value = fixture();
    value.sources.lighthouse.observations.find((item: any) => item.code === 'first-contentful-paint').title = input;
    refold(value);
    const payload = bytes(value);
    assert.doesNotThrow(() => adaptWqtNormalizedEvidence(payload, config));
    assert.equal(composeSiteAuditAnnex(report, payload, config, auditSelection).selected[0]!.sourceText, expected);
  }
  const reason = 'A'.repeat(239) + '😀Z';
  const scopedConfig: WqtAdapterConfig = {
    ...config, availability: { ...config.availability, lighthouse: { state: 'unavailable', reason } },
  };
  const payload = bytes(fixture());
  assert.doesNotThrow(() => adaptWqtNormalizedEvidence(payload, scopedConfig));
  const annex = composeSiteAuditAnnex(report, payload, scopedConfig, [select[0]!]);
  assert.equal(annex.sources[1]!.limitation, 'A'.repeat(239) + '…');
  assert.equal(annex.sources[1]!.observationCount, null);
  assert.throws(() => composeSiteAuditAnnex(report, Buffer.from('not-json'), config, select),
    (error: unknown) => error instanceof WqtAdapterError);
});

test('empty Lighthouse source metadata and ill-formed UTF-16 fail closed at WQT ingress instead of leaking through excerpt', () => {
  const emptyLighthouse = fixture();
  emptyLighthouse.sources.lighthouse.categoryScores = [];
  emptyLighthouse.sources.lighthouse.observations = [];
  refold(emptyLighthouse);

  const valid = composeSiteAuditAnnex(report, bytes(emptyLighthouse), config, [select[0]!]);
  const lighthouseStatus = valid.sources.find((item) => item.provider === 'lighthouse')!;
  assert.equal(lighthouseStatus.availability, 'available');
  assert.equal(lighthouseStatus.observationCount, 0);
  assert.equal(lighthouseStatus.reportedAt, emptyLighthouse.sources.lighthouse.fetchTime);
  assert.match(renderCustomerServiceReportHtml(report, valid), /Internal technical site audit evidence annex/);

  for (const malformedFetchTime of [
    '2026-10-02T00:00:00Z-\ud800',
    'A'.repeat(239) + '\ud800' + ' tail',
    'A'.repeat(245) + '\udc00',
  ]) {
    const illFormed = structuredClone(emptyLighthouse);
    illFormed.sources.lighthouse.fetchTime = malformedFetchTime;
    assert.throws(
      () => composeSiteAuditAnnex(report, bytes(illFormed), config, [select[0]!]),
      (error: unknown) => error instanceof WqtAdapterError && error.code === 'invalid_source',
    );
  }

  const oversizedEmpty = structuredClone(emptyLighthouse);
  const huge = 'x'.repeat(16_384);
  oversizedEmpty.sources.lighthouse.fetchTime = huge;
  oversizedEmpty.sources.lighthouse.requestedUrl = huge;
  oversizedEmpty.sources.lighthouse.finalUrl = huge;
  oversizedEmpty.sources.lighthouse.userAgent = huge;
  assert.throws(
    () => composeSiteAuditAnnex(report, bytes(oversizedEmpty), config, [select[0]!]),
    (error: unknown) => error instanceof WqtAdapterError && error.code === 'unit_too_large',
  );

  const illFormedReasonConfig: WqtAdapterConfig = {
    ...config,
    availability: {
      ...config.availability,
      lighthouse: { state: 'unavailable', reason: 'A'.repeat(245) + '\ud800' },
    },
  };
  assert.throws(
    () => composeSiteAuditAnnex(report, bytes(emptyLighthouse), illFormedReasonConfig, [select[0]!]),
    (error: unknown) => error instanceof WqtAdapterError && error.code === 'invalid_input',
  );
});
