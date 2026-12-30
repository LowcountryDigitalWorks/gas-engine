# Site Audit Brief Diff — Synthetic Conformance Fixtures & Runbook (`#181` P3)

Pure, zero-network contract-level conformance fixtures for validating any **Longitudinal Site Audit Brief Diff** implementation (`gas-engine#181` P3) against fail-closed invariants.

> **Scope notice:** Because these fixtures are contract-level specifications authored without reading the private live TypeScript return type of `src/operator/site-audit-brief.ts` (SHA `828cd13a848c8c43775a473582c80c2aa3835955`), map the abstract snapshot keys to the exact exported fields of `composeSiteAuditBrief` when wiring them into unit tests for Draft PR [#208](https://github.com/LowcountryDigitalWorks/gas-engine/pull/208).

## Files

- `fixtures.json` — 9 synthetic test cases covering `ok` (unchanged, improved, regressed), `unavailable` (missing baseline, missing current), and `not_comparable` (schema-version mismatch, collection-method mismatch, origin mismatch, one-sided optional `decloak`).
- `schema-expectations.json` — machine-readable invariants for allowed outcomes, determinism requirements, and score-delta rules.

## Case Matrix

| Case ID | Scenario | Expected Status | Expected Key Assertion |
|---|---|---|---|
| `DIFF-OK-001` | Identical snapshots, same origin/method/schema | `ok` | `added_ids: []`, `removed_ids: []`, `unchanged_count: 2`, `score_delta: 0` |
| `DIFF-OK-002` | Finding resolved (score improvement) | `ok` | `added_ids: []`, `removed_ids: ["WQT-002"]`, `score_delta: 8` |
| `DIFF-OK-003` | New finding introduced (score regression) | `ok` | `added_ids: ["DOM-014"]`, `removed_ids: []`, `score_delta: -6` |
| `DIFF-UNAVAIL-001` | Baseline snapshot missing (`null`) | `unavailable` | Never synthesize empty baseline |
| `DIFF-UNAVAIL-002` | Current snapshot missing (`null`) | `unavailable` | Never report all baseline findings as resolved |
| `DIFF-NC-001` | Schema version mismatch (`v1` vs `v2`) | `not_comparable` | Require explicit migration |
| `DIFF-NC-002` | Collection method mismatch (`crawl` vs `synthetic`) | `not_comparable` | Prevent cross-method trend claims |
| `DIFF-NC-003` | Origin mismatch (`https://a.example.test` vs `https://b.example.test`) | `not_comparable` | Reject cross-origin comparisons |
| `DIFF-NC-004` | Optional `decloak` present on only one side | `not_comparable` | `decloak` slice must not treat absence as 0 findings |

## Operator Runbook (When Aligning PR `#208`)

1. Pull `main` and Draft PR `#208` locally.
2. Inspect `src/operator/site-audit-brief.ts` verbatim and map `fixtures.json` snapshot fields to `composeSiteAuditBrief`'s actual return type.
3. Run the repository TypeScript check (`tsc --noEmit`) and unit tests.
4. Confirm CI (`CodeQL`, `secret-scan`, `contracts`) passes before marking PR `#208` ready for review.
