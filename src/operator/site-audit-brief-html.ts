import {
  MAX_SITE_AUDIT_BRIEF_HTML_BYTES,
  verifiedSiteAuditBriefSnapshot,
  type SiteAuditBrief,
  type SiteAuditBriefFact,
} from './site-audit-brief.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function text(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return escapeHtml(String(value));
  }
  return escapeHtml(JSON.stringify(value));
}

function factValue(fact: SiteAuditBriefFact): string {
  switch (fact.value.state) {
    case 'observed':
      return `${fact.value.value.type}:${String(fact.value.value.value)}`;
    case 'unknown':
    case 'unavailable':
    case 'not_collected':
    case 'not_applicable':
      return `${fact.value.state}: ${fact.value.reason}`;
    default: {
      const exhaustive: never = fact.value;
      return exhaustive;
    }
  }
}

function table(
  caption: string,
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  empty: string,
): string {
  const head = headers.map((header) => `<th scope="col">${escapeHtml(header)}</th>`).join('');
  const body = rows.length === 0
    ? `<tr><td colspan="${String(headers.length)}">${escapeHtml(empty)}</td></tr>`
    : rows.map((row) =>
      '<tr>' + row.map((cell) => `<td>${text(cell)}</td>`).join('') + '</tr>').join('');
  return `<div class="table-wrap"><table><caption>${escapeHtml(caption)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Render a verified same-process Site Audit Brief as escaped internal static HTML. */
export function renderSiteAuditBriefHtml(brief: SiteAuditBrief): string {
  const verified = verifiedSiteAuditBriefSnapshot(brief);
  const sources = table(
    'Source provenance and availability',
    ['Family', 'State', 'Limitation', 'SHA-256', 'Collection', 'Observed at', 'Count'],
    verified.sources.map((source) => [
      source.family,
      source.state,
      source.limitation ?? '—',
      source.inputSha256 ?? 'not supplied',
      source.collectionId ?? 'not supplied',
      source.observedAt ?? 'not supplied',
      source.observationCount ?? 'not verified',
    ]),
    'No sources are present.',
  );
  const facts = table(
    'Accepted source facts — not ranked',
    ['Family', 'Code', 'Kind', 'Source value', 'Evidence observations'],
    verified.facts.map((fact) => [
      fact.family,
      fact.code,
      fact.kind,
      factValue(fact),
      fact.evidence.observationIds.join(', ') || 'not verified',
    ]),
    'No verified source facts are present. This is not a passed audit.',
  );
  const selected = table(
    'Explicitly human-selected facts — not ranked',
    ['Family', 'Code', 'Source value'],
    verified.selected.map((fact) => [fact.family, fact.code, factValue(fact)]),
    'No technical observations were selected by the human reviewer; this is not a passed audit.',
  );
  const posture = verified.securityPosture;
  const postureSummary = table(
    'Decloak Security Posture — source observations only',
    ['State', 'Scan', 'Score', 'Grade', 'Critical', 'High', 'Medium', 'Low', 'Info', 'Findings'],
    [[
      posture.state,
      posture.scanId ?? 'not supplied',
      posture.score ?? 'not verified',
      posture.grade ?? 'not verified',
      posture.severityCounts.critical ?? 'not verified',
      posture.severityCounts.high ?? 'not verified',
      posture.severityCounts.medium ?? 'not verified',
      posture.severityCounts.low ?? 'not verified',
      posture.severityCounts.info ?? 'not verified',
      posture.findingCount ?? 'not verified',
    ]],
    'Decloak security posture is not supplied. This is not a passed audit.',
  );
  const postureFindings = table(
    'Decloak finding summaries — not ranked',
    ['Check', 'Severity', 'Title', 'Occurrences', 'Evidence', 'Provenance'],
    posture.summaries.map((summary) => [
      summary.checkId,
      summary.severity,
      summary.title,
      summary.occurrenceCount,
      summary.evidenceExcerpt ?? 'not supplied',
      summary.provenanceRef,
    ]),
    posture.state === 'supplied'
      ? 'No Decloak finding summaries were present in the supplied page.'
      : 'Decloak finding summaries are not verified.',
  );
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
<title>LDW internal Site Audit Brief</title>
<style>
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#102a3a;background:#f7f8f6;line-height:1.5}
*{box-sizing:border-box}body{margin:0}main{max-width:1100px;margin:auto;padding:2rem}h1,h2{line-height:1.2}
.internal{border:3px dashed #7a4e00;padding:1rem;background:#fff9e8}code{overflow-wrap:anywhere}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;background:#fff}
caption{text-align:left;font-weight:700;padding:.5rem 0}th,td{border:1px solid #d5dcda;padding:.55rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
<p class="internal"><strong>LDW INTERNAL REVIEW — NOT APPROVED FOR CUSTOMER DELIVERY</strong></p>
<h1>Source-bound technical Site Audit Brief</h1>
<p>Generated ${escapeHtml(verified.generatedAt)} for site ${escapeHtml(verified.scope.siteId)} at ${escapeHtml(verified.target)}.</p>
<p>Brief ID <code>${escapeHtml(verified.id)}</code>. Readiness ${escapeHtml(verified.readiness)}. Human review required. No automatic action.</p>
${sources}
${postureSummary}
${postureFindings}
${facts}
${selected}
<ul>${verified.missingness.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
<ul>${verified.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
</main>
</body>
</html>
`;
  if (Buffer.byteLength(html, 'utf8') > MAX_SITE_AUDIT_BRIEF_HTML_BYTES) {
    throw new Error('Site audit brief HTML exceeds the output byte bound.');
  }
  return html;
}
