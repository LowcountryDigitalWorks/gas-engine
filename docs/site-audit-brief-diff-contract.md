# Longitudinal Site Audit Brief Diff — Contract & Acceptance Ledger (`#181` P3)

**Status:** Draft specification (`docs/site-audit-brief-diff-contract`)  
**Related PRs:**  
- Roadmap reconciliation: [PR #207](https://github.com/LowcountryDigitalWorks/gas-engine/pull/207) (`docs/roadmap-reconciliation-2026-12-28`)  
- Diff prototype: [PR #208](https://github.com/LowcountryDigitalWorks/gas-engine/pull/208) (`feat/site-audit-brief-diff`)  
- Prior merged PR `#199`: **Merged** `2026-12-24T01:47:51Z` at `c768183eda81c3ed0568fa9440fc9f866944eec4` (owner approval lifted `business-operations#470` hold; see `#31` and `BO#470` reconciliation comments).

## 1. Purpose

Defines the fail-closed invariants for comparing two source-bound `SiteAuditBrief` snapshots (`wqt`, `domscan`, optional `decloak`) before PR `#208` leaves Draft status.

## 2. Fail-Closed States

| Condition | Required Diff Outcome | Notes |
|---|---|---|
| Either snapshot is missing / null / unbound | `unavailable` | Never synthesize an empty baseline |
| Schema version differs between baseline and current | `not_comparable` | Require explicit migration before diffing |
| Collection method differs (`method` mismatch) | `not_comparable` | Prevents apples-to-oranges trend claims |
| Target site / origin differs | `not_comparable` | Reject cross-origin comparisons |
| Optional `decloak` section present on only one side | `not_comparable` (for `decloak` slice) | Do not treat absent scan as "0 findings" |
| Valid comparable pair | `ok` | Output deterministic sorted `addedIds`, `removedIds`, `unchangedCount` |

## 3. Pre-Merge Alignment Checklist for PR `#208`

1. In a local checkout (or via reviewer commit), open `src/operator/site-audit-brief.ts` (SHA `828cd13a848c8c43775a473582c80c2aa3835955` on `main`).
2. Align `SiteAuditBriefSnapshot` in `src/operator/site-audit-brief-diff.ts` verbatim with the exported `composeSiteAuditBrief` return type.
3. Update `tests/operator/site-audit-brief-diff.test.ts` fixtures to match exact exported field names.
4. Run the repo TypeScript check and full test suite, verify CI green, and then convert PR `#208` from Draft to Ready for Review.

## 4. Recent Merged Baseline Ledger (`main` at `a2312d51`)

| PR | Commit | Date (UTC) | Scope |
|---|---|---|---|
| `#199` | `c768183e` | `2026-12-24` | Official modern-only MCP collection progress proof (merged; hold lifted) |
| `#200` | `de025070` | `2026-12-24` | MCP hardening |
| `#201` | `129b8ec3` | `2026-12-26` | `#181` WQT validation |
| `#202` | `3a697bd0` | `2026-12-26` | `#102` candidate triage |
| `#203` | `660323be` | `2026-12-26` | `#103` search anomaly |
| `#204` | `fec4c91f` | `2026-12-28` | SellSEO removal |
| `#205` | `21f886e5` | `2026-12-28` | Site Audit Brief JSON from WQT & DomScan |
| `#206` | `a2312d51` | `2026-12-28` | Read-only Decloak Security Posture adapter |
