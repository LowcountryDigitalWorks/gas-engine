# G.A.S. Roadmap Reconciliation — 2026-12-28 (LDW-34)

**Status:** Draft additive reconciliation note.  
**Base `main`:** `a2312d51d08e49d160fd7e4190410159f0b196d5` (2026-12-28)  
**Parent tracking:** [gas-engine#31](https://github.com/LowcountryDigitalWorks/gas-engine/issues/31) (`GAS-ROADMAP-002`) · [business-operations#280](https://github.com/LowcountryDigitalWorks/business-operations/issues/280) (`SEARCH-VISIBILITY-001`)  
**Cost class:** `$0` incremental spend. No runtime, schema, credential, or production change.

> **Why this is a separate file:** Existing `docs/roadmap.md` (`ef3d4c09c909c6e4087a1771e1e3da0ef18de96a`) and `docs/research/competitor-capability-matrix.md` (`b04c16a9df30e3041187f2cfd19e015cadcfa026`) should be merged with this note directly in review rather than overwritten blindly.

## 1. Live Completions Through 2026-12-28

| PR / Item | Status | Merged (UTC) | Summary |
| :--- | :--- | :--- | :--- |
| [PR #206](https://github.com/LowcountryDigitalWorks/gas-engine/pull/206) | Merged (`a2312d51`) | 2026-12-28T19:27:19Z | Adds read-only Decloak Security Posture adapter (`adaptDecloakScanEvidence`, `ldw.decloak-scan-evidence.v1`) and wires optional `decloak` input into `composeSiteAuditBrief` (JSON + escaped HTML + manifest SHA-256). 698 + 1 symlink tests, 11 wire schemas. |
| [PR #205](https://github.com/LowcountryDigitalWorks/gas-engine/pull/205) | Merged (`21f886e5`) | 2026-12-28T18:40:28Z | Source-bound Site Audit Brief JSON from WQT and DomScan (`#181`, `composeSiteAuditBrief`). 685 + 1 tests. |
| [PR #204](https://github.com/LowcountryDigitalWorks/gas-engine/pull/204) | Merged (`fec4c91f`) | 2026-12-28T18:40:24Z | Removes stale SellSEO references from `docs/research/competitor-capability-matrix.md`. |
| [PR #203](https://github.com/LowcountryDigitalWorks/gas-engine/pull/203) | Merged (`660323be`) | 2026-12-26T01:25:11Z | Bounded search anomaly & source-discontinuity detector (`#103`, `src/analysis/search-anomaly.ts`). |
| [PR #202](https://github.com/LowcountryDigitalWorks/gas-engine/pull/202) | Merged (`3a697bd0`) | 2026-12-26T01:22:27Z | Transparent rule-based candidate triage profile (`#102`). |
| [PR #201](https://github.com/LowcountryDigitalWorks/gas-engine/pull/201) | Merged (`129b8ec3`) | 2026-12-26T01:22:18Z | WQT empty-source metadata and UTF-16 well-formedness ingress validation (`#181`). |
| [PR #200](https://github.com/LowcountryDigitalWorks/gas-engine/pull/200) | Merged (`de025070`) | 2026-12-24T02:24:42Z | MCP error-code parity, cancellation boundary, and ingress hardening notes (`docs/mcp-error-and-ingress-hardening.md`). |

## 2. Provider & Connector Posture Updates (2026-12-28)

- **ZeroRank AI GSC mapping:** Remapped to `4346` (LDW) and `6617` (DFD). First-party Google Search Console authority remains read-only and external to G.A.S. runtime.
- **Windsor.ai Free tier:** Locked to **Microsoft Clarity (`4251`)**. Do not assume Windsor Free covers multi-account Search Console history beyond its 1-source / 1-account / 30-day constraint.

## 3. Discrepancy Flag — PR #199 Hold Status

- **Task-brief statement:** Notes from 2026-12-28 described [PR #199](https://github.com/LowcountryDigitalWorks/gas-engine/pull/199) (`feat(service): official modern-only MCP collection progress proof`) as held pending `business-operations#470` + Product acceptance.
- **Live GitHub state:** PR `#199` is **MERGED** on `main` at `c768183eda81c3ed0568fa9440fc9f866944eec4` (`2026-12-24T01:47:51Z`). Its commit message cites explicit owner approval lifting the BO `#470` IR and Product acceptance hold (`4/4` CI green).
- **Recommended action:** Owner / Product to confirm whether BO `#470` should be reconciled to reflect PR `#199`'s merged state, or whether any follow-on acceptance gate remains open on `business-operations#470`.

## 4. Stale Sections to Retire in `docs/roadmap.md` & `#31`

- Issue `#31` body (`2026-09-29`) still lists the early `0.10`/`0.11`/`0.12` sequence and treats WQT/GSC signal packs as upcoming. Releases through `0.26+` and `#102`/`#103`/`#181` (PRs `#201`–`#206`) are now merged on `main`.
- Any lingering reference in `docs/roadmap.md` to SellSEO, unmerged Decloak/Site Audit Brief work, or unmapped ZeroRank/Windsor connectors should be updated to match Sections 1–3 above.

## 5. Single Best Next Unblocked Code PR (`LDW-34`)

**Proposed slice:** **Bounded Longitudinal Site Audit Brief Diff (`#181` P3 foundation)** — pure/local helper in `src/report/` (no new wire schema, no network, no database, `$0` spend).

- **Scope:** Accept two source-bound `SiteAuditBrief` JSON snapshots (`baseline`, `current`) produced by `composeSiteAuditBrief` (WQT + DomScan + optional `decloak`). Verify matching site/origin, adapter method, and schema version; fail closed to `not_comparable` or `unavailable` on mismatch or missing sections.
- **Why this over `#108`, `#109`, or `#49`:**
  - `#108` (`BUSINESS-OUTCOME-CONTEXT-001`) is explicitly gated on authorized aggregate analytics/CRM evidence.
  - `#109` (`REPUTATION-EVIDENCE-001`) is explicitly gated on recurring Web Care proof and GBP policy boundaries.
  - `#49` (Internal-Link Coverage) is explicitly blocked on upstream SiteOne graph export.
  - `#181` already landed its core brief (`#205`) and optional Decloak posture adapter (`#206`), making deterministic before/after audit delta the highest-leverage unblocked code slice.
