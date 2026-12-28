# Decloak Security Posture adapter — read-only local candidate

**Source status:** Application-local candidate over already-normalized Decloak `get_scan` + `get_scan_findings` shaped evidence. This is **not** a Product-accepted release, live scanner, or customer-delivery authorization. Package version and canonical wire contracts are unchanged.

## Purpose

`adaptDecloakScanEvidence(bytes, trustedConfig)` consumes one sanitized Decloak scan-and-findings artifact. It does not start scans, poll Decloak, call MCP/HTTP, hold credentials, or depend on a hosted share link.

Supported source contract:

- schema: `ldw.decloak-scan-evidence.v1`
- provider: `decloak`
- adapter: `ldw-decloak-security-posture-adapter`
- mapping: `1.0.0`
- input bound: 262 144 bytes
- findings bound: 200 occurrence rows / 32 grouped summaries

The parser is strict and rejects unknown fields, unsupported schema versions, invalid UTF-8/JSON, trusted identity mismatch, incomplete scans, share/report link material, malformed HTTPS origins, and artifacts outside byte bounds.

## Source semantics

Decloak score, grade, and finding counts are **source observations**, not an LDW health grade, severity policy, or combined site score.

- Observed numeric zero in `findingCounts` remains zero.
- Omitted or null `score`, `grade`, timestamps, or `findingCounts` stay `null`. They are never fabricated as zero or a default grade.
- Finding occurrence rows are grouped into bounded summaries by `checkId` (for example HSTS max-age). Grouping is descriptive only.
- Incomplete pagination keeps `findingsComplete: false` and does not invent missing rows.
- Hosted share links are rejected. Provenance refs bind scan, findings, and collection identity only.

## Trusted configuration boundary

Trusted caller configuration supplies:

- canonical G.A.S. scope;
- expected opaque `siteId`;
- exact canonical HTTPS `origin`;
- optional expected scan ID;
- provider connection ID;
- `collectedAt` / `receivedAt`;
- source availability.

Artifact `siteId`, scan URL, finding page URLs, score, and hashes are evidence only. They cannot mint tenant, site, or connection authority. Scan URL origin and any finding `pageUrl` origin must equal the trusted HTTPS origin.

## Non-authority

No live Decloak networking, scan creation, retest, schedule, share-link fetch, canonical schema, persistence, runtime AI, recommendation, remediation, customer evidence, or Release 1.0 deployment is authorized.

See [Site Audit Brief](../site-audit-brief.md) for optional Security Posture composition.
