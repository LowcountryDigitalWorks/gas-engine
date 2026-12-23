# MCP Error Contract & Adjacent Ingress Hardening Notes

Non-overlapping reference companion to PR `#199` (`search-dna10-mcp-single-tool`, exact head `2b589d8f9ad333231c46cf82123e4f2becd22bfd` — **MERGE HELD** pending author-excluded independent review via `BO #470` and separate Product acceptance). This document does not modify PR `#199`, `docs/service-capability-registry.md`, runtime code, dependencies, or workflows.

## 1. REST vs. MCP Error-Code Contract Parity

Both surfaces delegate strictly to the same read-only `get_collection_progress` service (`src/service/collection-progress.ts`) using tenant authority derived exclusively from a registered opaque principal. Neither echoes raw credentials, stack traces, or private scope identifiers.

| Condition | REST (`src/service/http.ts`) | MCP (`src/service/mcp.ts`, PR `#199`) | Cache & Framing Guarantee |
| --- | --- | --- | --- |
| Missing/invalid Bearer token | `401` (`WWW-Authenticate: Bearer`) | `401` (`WWW-Authenticate: Bearer`, `unauthenticated`) | `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` |
| Wrong HTTP method | `405` (`Allow: GET`) | `405` (`Allow: POST`, `invalid_request`) | No service invocation |
| Malformed body / extra selector / wrong `Origin` or `Host` / `mcp-session-id` / bad protocol version | `400` | `400` (`invalid_request`) | Rejected before service invocation |
| Request body exceeds 48 KiB | Bounded | `413` (`invalid_request`) | Stream cancelled before parse |
| Non-JSON `Content-Type` or non-`identity` `Content-Encoding` | Bounded | `415` (`invalid_request`) | Rejected before body read |
| Absent or unauthorized collection/scope | `404` (indistinguishable) | `200` tool result `{ isError: true, content: [{ type: 'text', text: 'not_found' }] }` | Same opaque error for missing and denied |
| Cancelled / late-aborted modern request (`2026-07-28`) | N/A | `400` (`invalid_request`) before handler returns, or `cancelled` tool error | `200` & `202` both rechecked after `await sdk.close()` |
| Invalid output, auth throw, forged principal, or SDK cleanup rejection | `500` (sanitized) | `500` (`internal_error`) or `200` tool result `internal_error` | No field names or internal details leaked |

## 2. Modern-Only `2026-07-28` Cancellation Boundary

- Legacy 2025-era MCP (`2025-11-25`) is explicitly rejected (`legacy: 'reject'`) because stateless legacy cancellation notifications cannot guarantee suppression of the original response.
- Modern `2026-07-28` cancellation guarantees that a request aborted before the handler returns suppresses any successful `200` (`tools/call`) or `202` (`notifications/initialized`) response — including when abort fires during `finally { await sdk.close(); }`.
- It does **not** guarantee cancellation of an already-started underlying SQLite read.
- Aborts occurring **after** the handler returns a `Response` are outside the in-process commitment boundary.

## 3. Adjacent Follow-On Hardening Backlog (Non-Blocking for PR `#199`)

1. **Raw duplicate-key JSON ingress guard** *(flagged in PR `#199` review `c7443538586`)*: Post-parse `canonicalJson()` validates the parsed object passed to the SDK, but does not reject duplicate raw keys in incoming JSON bytes (e.g., `{"a":1,"a":2}`). A future deployment/ingress layer or strict byte-level JSON scanner should reject duplicate object keys before passing `parsedBody` downstream.
2. **Raw URL / query-alias ingress validation**: Because the Fetch `URL` parser normalizes URLs before `src/service/http.ts` inspects query keys, raw ingress validation remains a deployment gate for REST endpoints.
3. **Node 24 local toolchain parity**: Repository engines require Node `>=24.22.1 <25` and `npm@11.19.1`; keeping sandbox/devcontainer images aligned avoids relying solely on hosted CI for `@modelcontextprotocol/server@2.4.0` test execution.
4. **Search DnA roadmap sequencing (post-`#199`)**:
   - `#181`: source-bound site audit annex inside existing `service-brief` / `customer-report` HTML after WQT `#78`.
   - `#102` (triage buckets), `#103` (anomaly + source discontinuity), `#108` (aggregate outcome context), `#109` (provider-preserving review trends): keep research-gated until real reporting friction proves value.
   - `#49`: parked on upstream SiteOne opt-in graph export.
