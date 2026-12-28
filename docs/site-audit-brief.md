# Internal Site Audit Brief — deterministic JSON over accepted WQT, DomScan, and optional Decloak facts

**Source status:** Candidate under [GAS-REPORT-SITE-AUDIT-001 #181](https://github.com/LowcountryDigitalWorks/gas-engine/issues/181). This is an application-local reporting composition for independent validation, **not a Product-accepted release or customer-facing report authorization**. Package version and canonical wire contracts are unchanged.

## What it does

`composeSiteAuditBrief(issuedTenantContext, request)` builds one deterministic internal brief from:

- already-issued trusted `TenantContext`;
- exact trusted `scope` and canonical HTTPS `target`;
- optional original WQT `ldw.website-quality.v1` **minor 3** bytes plus separately trusted `WqtAdapterConfig`;
- optional original DomScan `ldw.wqt-domscan-sidecar.v1` `dns_security` and/or `agent_readiness` bytes plus separately trusted `DomscanAdapterConfig`;
- optional already-normalized Decloak `ldw.decloak-scan-evidence.v1` scan + findings bytes plus separately trusted `DecloakAdapterConfig`;
- zero to three **explicitly human-selected** family/code pairs.

The composer reuses accepted `adaptWqtNormalizedEvidence` and `adaptDomscanSidecarEvidence` / `validateDomscanWindow`, plus the local `adaptDecloakScanEvidence` / `validateDecloakWindow` seam. It does not fetch providers, start Decloak scans, issue tenant authority, persist evidence, or invent missing metrics.

Every supplied source config must match the issued tenant and the request on `tenantId`, `siteId`, `siteScopeRevisionId`, and canonical HTTPS origin. Matching only a hostname or source-native site ID is insufficient.

## JSON, HTML, and package

- `serializeSiteAuditBriefJson(brief)` emits pretty JSON plus a trailing newline, bounded to 750,000 UTF-8 bytes.
- `renderSiteAuditBriefHtml(brief)` emits escaped, CSP-restricted, no-script, no-network internal HTML.
- `assembleSiteAuditBriefPackage(brief, html)` emits `site-audit-brief.json`, `site-audit-brief.html`, and `package-manifest.json` with exact SHA-256 and byte counts. All files are `ldw_internal`.

Serialized, cloned, or manufactured brief objects are **not** display or package authority. Recompose from exact original source bytes and separately trusted configuration.

This package is independent of the accepted Release 0.18 managed-service run file set. Existing customer-report JSON/HTML and the WQT-only Site Audit Annex remain unchanged.

## Evidence interpretation

- SiteOne overall/category scores, finding statuses, and typed facts are source observations.
- Lighthouse numeric scores are 0–1 only when `scoreDisplayMode` is `binary` or `numeric`. Source zero remains zero. Other modes are `not_applicable`.
- DomScan `present`/`absent` remain observed source text. `not_detected`, `unknown`, and `inconclusive` remain `unknown`. `not_applicable` stays `not_applicable`.
- `sourceNative.agentReadinessScore` is never emitted as a brief score.
- Decloak score, grade, and severity counts remain source observations. Observed zero stays zero. Omitted or unavailable Decloak keeps `securityPosture.score`, `grade`, `findingCount`, and every severity count as `null`.
- Unavailable or omitted sources keep `observationCount: null` and contribute explicit missingness, never a healthy or failed site claim.
- Evidence refs bind accepted collection, source, and observation IDs. Those IDs are selectors/provenance only.
- Optional omitted Decloak does not change WQT-only or WQT+DomScan readiness.

## LDW dogfood shape

Internal dogfooding may bind trusted G.A.S. site `site-003` to `https://lowcountrydigitalworks.com` when separately authorized local artifacts exist. Public tests use clearly synthetic WQT/DomScan/Decloak fixtures with that same trusted site/origin shape. Real scan output, customer evidence, and private runtime files do not belong in this repository.

## Non-authority

No provider networking, credentials, runtime AI, canonical schema, persistence, customer delivery, combined SEO/health score, automatic recommendation, or Release 1.0 deployment is authorized.

See [Site Audit Annex](site-audit-annex.md), [WQT adapter](adapters/wqt.md), [DomScan adapter](adapters/domscan.md), and [Decloak adapter](adapters/decloak.md).
