import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomscanAdapterConfig } from '../src/adapters/domscan.js';
import type { WqtAdapterConfig } from '../src/adapters/wqt.js';
import {
  assembleSiteAuditBriefPackage,
  composeSiteAuditBrief,
} from '../src/operator/site-audit-brief.js';
import { renderSiteAuditBriefHtml } from '../src/operator/site-audit-brief-html.js';
import { createTestTenantContext } from '../tests/support/tenant-authority.js';

const artifactDirectory = resolve('local-artifacts/site-audit-brief');
mkdirSync(artifactDirectory, { recursive: true });

const wqt = JSON.parse(readFileSync('tests/fixtures/wqt-normalized-v1.2.json', 'utf8')) as Record<string, unknown>;
wqt.schemaMinorVersion = 3;
wqt.siteId = 'site-003';
wqt.target = 'https://lowcountrydigitalworks.com';
const lighthouse = wqt.sources as { lighthouse: { requestedUrl: string; finalUrl: string } };
lighthouse.lighthouse.requestedUrl = 'https://lowcountrydigitalworks.com/';
lighthouse.lighthouse.finalUrl = 'https://lowcountrydigitalworks.com/';

const dns = JSON.parse(readFileSync('tests/fixtures/domscan-dns-security-sidecar.v1.json', 'utf8')) as Record<string, unknown>;
dns.siteId = 'site-003';
dns.origin = 'https://lowcountrydigitalworks.com';

const agent = JSON.parse(readFileSync('tests/fixtures/domscan-agent-readiness-sidecar.v1.json', 'utf8')) as Record<string, unknown>;
agent.siteId = 'site-003';
agent.origin = 'https://lowcountrydigitalworks.com';
agent.requestedRootUrl = 'https://lowcountrydigitalworks.com/';
agent.finalRootUrl = 'https://lowcountrydigitalworks.com/';

const scope = {
  tenantId: 'tenant-ldw',
  siteId: 'site-003',
  siteScopeRevisionId: 'ldw-site-003-r1',
};
const wqtConfig: WqtAdapterConfig = {
  scope,
  expectedSiteId: 'site-003',
  expectedTargetOrigin: 'https://lowcountrydigitalworks.com',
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
const dnsConfig: DomscanAdapterConfig = {
  scope,
  expectedSiteId: 'site-003',
  expectedOrigin: 'https://lowcountrydigitalworks.com',
  expectedEndpoint: 'dns_security',
  providerConnectionId: 'synthetic-domscan-connection',
  collectedAt: '2026-11-07T12:05:00.000Z',
  receivedAt: '2026-11-07T12:06:00.000Z',
  availability: { state: 'available', reference: 'synthetic-domscan-dns-export' },
};
const agentConfig: DomscanAdapterConfig = {
  scope,
  expectedSiteId: 'site-003',
  expectedOrigin: 'https://lowcountrydigitalworks.com',
  expectedEndpoint: 'agent_readiness',
  providerConnectionId: 'synthetic-domscan-connection',
  collectedAt: '2026-11-07T12:06:00.000Z',
  receivedAt: '2026-11-07T12:07:00.000Z',
  availability: { state: 'available', reference: 'synthetic-domscan-agent-export' },
};

const brief = composeSiteAuditBrief(createTestTenantContext('tenant-ldw'), {
  version: 'site-audit-brief.v1',
  scope,
  target: 'https://lowcountrydigitalworks.com',
  generatedAt: '2026-12-28T18:00:00.000Z',
  wqt: { normalizedBytes: Buffer.from(JSON.stringify(wqt), 'utf8'), trustedConfig: wqtConfig },
  domscanDns: { sidecarBytes: Buffer.from(JSON.stringify(dns), 'utf8'), trustedConfig: dnsConfig },
  domscanAgent: { sidecarBytes: Buffer.from(JSON.stringify(agent), 'utf8'), trustedConfig: agentConfig },
  selections: [
    { family: 'wqt.siteone', code: 'redirects' },
    { family: 'wqt.lighthouse', code: 'first-contentful-paint' },
    { family: 'domscan.dns_security', code: 'spf' },
  ],
});
const html = renderSiteAuditBriefHtml(brief);
const pack = assembleSiteAuditBriefPackage(brief, html);
assert.equal(brief.scope.siteId, 'site-003');
assert.equal(brief.readiness, 'ready');
assert.match(html, /script-src 'none'/);

for (const file of pack.files) {
  writeFileSync(resolve(artifactDirectory, file.filename), file.content, { flag: 'w' });
  console.log(
    'Site audit brief preview: filename=' + file.filename
    + '; classification=LDW_INTERNAL / SYNTHETIC; sha256=' + file.sha256
    + '; bytes=' + String(file.byteCount),
  );
}
