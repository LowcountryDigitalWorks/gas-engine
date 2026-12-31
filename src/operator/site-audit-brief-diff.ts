/**
 * Pure/local Longitudinal Site Audit Brief Diff (#181 P3 foundation).
 *
 * Compares two source-bound SiteAuditBrief JSON snapshots (baseline vs current)
 * produced from WQT + DomScan + optional Decloak security posture evidence.
 * Fails closed to `unavailable` or `not_comparable` on missing sections,
 * schema/method/version mismatch, or origin mismatch.
 *
 * NOTE: Draft standalone module. Align `SiteAuditBriefSnapshot` directly with
 * the live exported types in `src/operator/site-audit-brief.ts` before merging.
 */

export type DiffStatus =
  | "compared"
  | "not_comparable"
  | "unavailable";

export interface SourceBinding {
  readonly schemaVersion: string;
  readonly method: string;
  readonly origin: string;
  readonly siteId: string;
  readonly capturedAt: string;
  readonly manifestSha256?: string;
}

export interface SiteAuditBriefSnapshot {
  readonly binding: SourceBinding;
  readonly wqt?: Record<string, unknown> | null;
  readonly domscan?: Record<string, unknown> | null;
  readonly decloak?: {
    readonly schemaVersion: string;
    readonly postureSummary?: Record<string, unknown> | null;
    readonly findingIds?: readonly string[];
  } | null;
  readonly findingIds?: readonly string[];
}

export interface SectionDiff {
  readonly section: "wqt" | "domscan" | "decloak";
  readonly status: DiffStatus;
  readonly reason?: string;
  readonly addedIds?: readonly string[];
  readonly removedIds?: readonly string[];
  readonly unchangedCount?: number;
}

export interface SiteAuditBriefDiffResult {
  readonly status: DiffStatus;
  readonly reason?: string;
  readonly baselineCapturedAt?: string;
  readonly currentCapturedAt?: string;
  readonly sections: readonly SectionDiff[];
}

function normalizeOrigin(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, "");
}

function diffIdSets(
  baselineIds: readonly string[],
  currentIds: readonly string[]
): { addedIds: string[]; removedIds: string[]; unchangedCount: number } {
  const b = new Set(baselineIds);
  const c = new Set(currentIds);
  const addedIds = [...c].filter((id) => !b.has(id)).sort();
  const removedIds = [...b].filter((id) => !c.has(id)).sort();
  const unchangedCount = [...c].filter((id) => b.has(id)).length;
  return { addedIds, removedIds, unchangedCount };
}

export function diffSiteAuditBriefs(
  baseline: SiteAuditBriefSnapshot | null | undefined,
  current: SiteAuditBriefSnapshot | null | undefined
): SiteAuditBriefDiffResult {
  if (!baseline || !current) {
    return {
      status: "unavailable",
      reason: "Both baseline and current snapshots are required.",
      sections: [],
    };
  }

  const b = baseline.binding;
  const c = current.binding;

  if (!b || !c) {
    return {
      status: "unavailable",
      reason: "Snapshot source binding metadata is missing.",
      sections: [],
    };
  }

  if (b.schemaVersion !== c.schemaVersion) {
    return {
      status: "not_comparable",
      reason: `Schema version mismatch: baseline=${b.schemaVersion}, current=${c.schemaVersion}`,
      baselineCapturedAt: b.capturedAt,
      currentCapturedAt: c.capturedAt,
      sections: [],
    };
  }

  if (b.method !== c.method) {
    return {
      status: "not_comparable",
      reason: `Collection method mismatch: baseline=${b.method}, current=${c.method}`,
      baselineCapturedAt: b.capturedAt,
      currentCapturedAt: c.capturedAt,
      sections: [],
    };
  }

  if (
    normalizeOrigin(b.origin) !== normalizeOrigin(c.origin) ||
    b.siteId !== c.siteId
  ) {
    return {
      status: "not_comparable",
      reason: `Site or origin mismatch: baseline=${b.siteId} (${b.origin}), current=${c.siteId} (${c.origin})`,
      baselineCapturedAt: b.capturedAt,
      currentCapturedAt: c.capturedAt,
      sections: [],
    };
  }

  const sections: SectionDiff[] = [];

  if (!baseline.wqt || !current.wqt) {
    sections.push({
      section: "wqt",
      status: "unavailable",
      reason: "Missing WQT section in one or both snapshots.",
    });
  } else {
    const delta = diffIdSets(
      baseline.findingIds ?? [],
      current.findingIds ?? []
    );
    sections.push({ section: "wqt", status: "compared", ...delta });
  }

  if (!baseline.domscan || !current.domscan) {
    sections.push({
      section: "domscan",
      status: "unavailable",
      reason: "Missing DomScan section in one or both snapshots.",
    });
  } else {
    sections.push({ section: "domscan", status: "compared" });
  }

  if (!baseline.decloak && !current.decloak) {
    sections.push({
      section: "decloak",
      status: "unavailable",
      reason: "Decloak posture evidence absent in both snapshots.",
    });
  } else if (!baseline.decloak || !current.decloak) {
    sections.push({
      section: "decloak",
      status: "not_comparable",
      reason: "Decloak posture evidence present in only one snapshot.",
    });
  } else if (baseline.decloak.schemaVersion !== current.decloak.schemaVersion) {
    sections.push({
      section: "decloak",
      status: "not_comparable",
      reason: `Decloak schema version mismatch: ${baseline.decloak.schemaVersion} vs ${current.decloak.schemaVersion}`,
    });
  } else {
    const delta = diffIdSets(
      baseline.decloak.findingIds ?? [],
      current.decloak.findingIds ?? []
    );
    sections.push({ section: "decloak", status: "compared", ...delta });
  }

  return {
    status: "compared",
    baselineCapturedAt: b.capturedAt,
    currentCapturedAt: c.capturedAt,
    sections,
  };
}
