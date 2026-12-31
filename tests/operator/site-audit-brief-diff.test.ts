import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  diffSiteAuditBriefs,
  type SiteAuditBriefSnapshot,
} from "../../src/operator/site-audit-brief-diff.js";

function baseSnapshot(
  overrides: Partial<SiteAuditBriefSnapshot> = {}
): SiteAuditBriefSnapshot {
  return {
    binding: {
      schemaVersion: "ldw.site-audit-brief.v1",
      method: "wqt+domscan",
      origin: "https://example.com",
      siteId: "site-example",
      capturedAt: "2026-12-01T00:00:00Z",
    },
    wqt: { ok: true },
    domscan: { ok: true },
    findingIds: ["wqt-1", "wqt-2"],
    decloak: {
      schemaVersion: "ldw.decloak-scan-evidence.v1",
      findingIds: ["dec-1"],
    },
    ...overrides,
  };
}

describe("diffSiteAuditBriefs", () => {
  it("fails closed to unavailable when a snapshot is missing", () => {
    const res = diffSiteAuditBriefs(baseSnapshot(), null);
    assert.equal(res.status, "unavailable");
    assert.deepEqual(res.sections, []);
  });

  it("fails closed to not_comparable on schema version mismatch", () => {
    const b = baseSnapshot();
    const c = baseSnapshot({
      binding: { ...b.binding, schemaVersion: "ldw.site-audit-brief.v2" },
    });
    const res = diffSiteAuditBriefs(b, c);
    assert.equal(res.status, "not_comparable");
    assert.match(res.reason ?? "", /Schema version mismatch/);
  });

  it("fails closed to not_comparable on method mismatch", () => {
    const b = baseSnapshot();
    const c = baseSnapshot({
      binding: { ...b.binding, method: "wqt-only" },
    });
    const res = diffSiteAuditBriefs(b, c);
    assert.equal(res.status, "not_comparable");
    assert.match(res.reason ?? "", /Collection method mismatch/);
  });

  it("fails closed to not_comparable on origin mismatch", () => {
    const b = baseSnapshot();
    const c = baseSnapshot({
      binding: { ...b.binding, origin: "https://other.example.com" },
    });
    const res = diffSiteAuditBriefs(b, c);
    assert.equal(res.status, "not_comparable");
    assert.match(res.reason ?? "", /Site or origin mismatch/);
  });

  it("computes deterministic added/removed/unchanged IDs when comparable", () => {
    const b = baseSnapshot();
    const c = baseSnapshot({
      binding: { ...b.binding, capturedAt: "2026-12-28T00:00:00Z" },
      findingIds: ["wqt-2", "wqt-3"],
      decloak: {
        schemaVersion: "ldw.decloak-scan-evidence.v1",
        findingIds: ["dec-1", "dec-2"],
      },
    });
    const res = diffSiteAuditBriefs(b, c);
    assert.equal(res.status, "compared");
    const wqt = res.sections.find((s) => s.section === "wqt");
    assert.deepEqual(wqt?.addedIds, ["wqt-3"]);
    assert.deepEqual(wqt?.removedIds, ["wqt-1"]);
    assert.equal(wqt?.unchangedCount, 1);

    const decloak = res.sections.find((s) => s.section === "decloak");
    assert.equal(decloak?.status, "compared");
    assert.deepEqual(decloak?.addedIds, ["dec-2"]);
    assert.deepEqual(decloak?.removedIds, []);
  });

  it("marks decloak not_comparable when present in only one snapshot", () => {
    const b = baseSnapshot({ decloak: null });
    const c = baseSnapshot();
    const res = diffSiteAuditBriefs(b, c);
    assert.equal(res.status, "compared");
    const decloak = res.sections.find((s) => s.section === "decloak");
    assert.equal(decloak?.status, "not_comparable");
  });
});
