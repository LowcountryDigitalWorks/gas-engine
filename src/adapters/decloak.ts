import { types } from 'node:util';
import { z } from 'zod';
import {
  availability as availabilitySchema,
  identifier,
  scope as scopeSchema,
  timestamp,
} from '../contracts/primitives.js';
import type { Contract } from '../contracts/wire.js';
import { hashCanonicalJson, sha256Bytes } from '../lib/canonical-json.js';
import type { Scope } from '../persistence/repository.js';

/**
 * Pure/local Decloak Security Posture adapter. Consumes already-normalized
 * get_scan + get_scan_findings shaped evidence. Never starts scans, never
 * calls Decloak, and never depends on a hosted share link.
 */
export const DECLOAK_INPUT_SCHEMA_VERSION = 'ldw.decloak-scan-evidence.v1' as const;
export const DECLOAK_PROVIDER_ID = 'decloak' as const;
export const DECLOAK_ADAPTER_ID = 'ldw-decloak-security-posture-adapter' as const;
export const DECLOAK_MAPPING_VERSION = '1.0.0' as const;
export const DECLOAK_SOURCE_SCHEMA_ID = 'ldw.decloak-scan-evidence' as const;
export const DECLOAK_SOURCE_SCHEMA_VERSION = 'v1' as const;
export const MAX_DECLOAK_INPUT_BYTES = 262_144 as const;
export const MAX_DECLOAK_FINDINGS = 200 as const;
export const MAX_DECLOAK_SUMMARIES = 32 as const;
export const DECLOAK_SITE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const DECLOAK_SEVERITIES = Object.freeze([
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const);

export type DecloakSeverity = typeof DECLOAK_SEVERITIES[number];

export type DecloakAdapterErrorCode =
  | 'invalid_input'
  | 'invalid_utf8'
  | 'invalid_json'
  | 'invalid_source'
  | 'unsupported_schema'
  | 'configuration_mismatch'
  | 'input_too_large'
  | 'bound_exceeded'
  | 'invalid_output';

export class DecloakAdapterError extends Error {
  override name = 'DecloakAdapterError';

  constructor(
    readonly code: DecloakAdapterErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface DecloakAdapterConfig {
  readonly scope: Scope;
  readonly expectedSiteId: string;
  readonly expectedOrigin: string;
  readonly expectedScanId?: string;
  readonly providerConnectionId: string;
  readonly collectedAt: string;
  readonly receivedAt: string;
  readonly availability: Contract<'sourceRecord'>['availability'];
}

export interface DecloakSeverityCounts {
  readonly critical: number | null;
  readonly high: number | null;
  readonly medium: number | null;
  readonly low: number | null;
  readonly info: number | null;
}

export interface DecloakFindingSummary {
  readonly checkId: string;
  readonly severity: DecloakSeverity;
  readonly category: string;
  readonly title: string;
  readonly occurrenceCount: number;
  readonly evidenceExcerpt: string | null;
  readonly samplePageUrl: string | null;
  readonly findingIds: readonly string[];
  readonly provenanceRef: string;
}

export interface DecloakAdaptationResult {
  readonly providerId: typeof DECLOAK_PROVIDER_ID;
  readonly adapterId: typeof DECLOAK_ADAPTER_ID;
  readonly adapterVersion: typeof DECLOAK_MAPPING_VERSION;
  readonly sourceSchemaId: typeof DECLOAK_SOURCE_SCHEMA_ID;
  readonly sourceSchemaVersion: typeof DECLOAK_SOURCE_SCHEMA_VERSION;
  readonly inputSha256: string;
  readonly scanId: string;
  readonly siteId: string;
  readonly origin: string;
  readonly scanUrl: string;
  readonly status: 'complete';
  readonly score: number | null;
  readonly grade: string | null;
  readonly createdAt: string | null;
  readonly completedAt: string | null;
  readonly severityCounts: DecloakSeverityCounts;
  readonly findingCount: number | null;
  readonly findingsComplete: boolean;
  readonly summaries: readonly DecloakFindingSummary[];
  readonly provenance: Readonly<{
    scanRef: string;
    findingsRef: string;
    collectionRef: string;
  }>;
  readonly availability: Contract<'sourceRecord'>['availability'];
}

const siteIdSchema = z.string().regex(DECLOAK_SITE_ID_PATTERN);
const severitySchema = z.enum(DECLOAK_SEVERITIES);
const countSchema = z.number().int().min(0).max(1_000_000);
const gradeSchema = z.string().min(1).max(8).regex(/^[A-F][+-]?$/);

const findingCountsSchema = z.strictObject({
  critical: countSchema,
  high: countSchema,
  medium: countSchema,
  low: countSchema,
  info: countSchema,
});

const scanSchema = z.strictObject({
  id: identifier,
  url: z.string().min(1).max(2_048),
  status: z.literal('complete'),
  score: z.number().int().min(0).max(100).nullable().optional(),
  grade: gradeSchema.nullable().optional(),
  createdAt: timestamp.nullable().optional(),
  completedAt: timestamp.nullable().optional(),
  findingCounts: findingCountsSchema.nullable().optional(),
  tier: z.string().min(1).max(32).optional(),
  plan: z.string().min(1).max(32).optional(),
  failureReason: z.null().optional(),
  activeTesting: z.null().optional(),
  pentest: z.null().optional(),
});

const findingSchema = z.strictObject({
  id: identifier,
  scanId: identifier,
  severity: severitySchema,
  category: z.string().min(1).max(128).regex(/\S/),
  title: z.string().min(1).max(240).regex(/\S/),
  checkId: identifier,
  description: z.string().min(1).max(2_048).regex(/\S/).optional(),
  evidence: z.string().min(1).max(512).regex(/\S/).optional(),
  location: z.string().min(1).max(2_048).regex(/\S/).optional(),
  pageUrl: z.string().min(1).max(2_048).optional(),
  layer: z.number().int().min(0).max(32).optional(),
  observedAt: z.strictObject({
    point: z.string().min(1).max(32).regex(/\S/),
    vendorId: z.string().min(1).max(64).regex(/\S/).optional(),
    vendorName: z.string().min(1).max(64).regex(/\S/).optional(),
  }).optional(),
});

const paginationSchema = z.strictObject({
  page: z.number().int().min(1).max(10_000),
  pageSize: z.number().int().min(1).max(200),
  total: countSchema,
  totalPages: z.number().int().min(0).max(10_000),
});

const artifactSchema = z.strictObject({
  schemaVersion: z.literal(DECLOAK_INPUT_SCHEMA_VERSION),
  provider: z.literal(DECLOAK_PROVIDER_ID),
  evidenceOnly: z.literal(true),
  siteId: siteIdSchema,
  origin: z.string().min(1).max(2_048),
  scan: scanSchema,
  findings: z.array(findingSchema).max(MAX_DECLOAK_FINDINGS),
  pagination: paginationSchema.optional(),
});

const configSchema = z.strictObject({
  scope: scopeSchema,
  expectedSiteId: siteIdSchema,
  expectedOrigin: z.string().min(1).max(2_048),
  expectedScanId: identifier.optional(),
  providerConnectionId: identifier,
  collectedAt: timestamp,
  receivedAt: timestamp,
  availability: availabilitySchema,
});

type ParsedArtifact = z.infer<typeof artifactSchema>;
type ParsedConfig = z.infer<typeof configSchema>;

const verifiedWindows = new WeakMap<DecloakAdaptationResult, DecloakAdaptationResult>();

function fail(code: DecloakAdapterErrorCode, message: string): never {
  throw new DecloakAdapterError(code, message);
}

function asciiCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function severityRank(severity: DecloakSeverity): number {
  switch (severity) {
    case 'critical':
      return 0;
    case 'high':
      return 1;
    case 'medium':
      return 2;
    case 'low':
      return 3;
    case 'info':
      return 4;
    default: {
      const exhaustive: never = severity;
      return exhaustive;
    }
  }
}

function excerpt(value: string | undefined): string | null {
  if (value === undefined) return null;
  const compact = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (compact.length < 1) return null;
  if (compact.length <= 240) return compact;
  return compact.slice(0, 240) + '…';
}

function validateHttpsOrigin(value: string, label: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('invalid_source', `${label} must be an absolute HTTPS origin URL.`);
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    fail('invalid_source', `${label} must use HTTPS without credentials.`);
  }
  if (url.port !== '' && url.port !== '443') {
    fail('invalid_source', `${label} must not specify a non-default port.`);
  }
  if (url.pathname !== '' && url.pathname !== '/') {
    fail('invalid_source', `${label} must not include a path.`);
  }
  if (url.search !== '' || url.hash !== '') {
    fail('invalid_source', `${label} must not include query or hash.`);
  }
  if (value !== `https://${url.hostname}`) {
    fail('invalid_source', `${label} must be the canonical HTTPS origin without path, query, hash, or trailing slash.`);
  }
}

function httpsOriginOf(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('invalid_source', `${label} must be an absolute HTTPS URL.`);
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    fail('invalid_source', `${label} must use HTTPS without credentials.`);
  }
  if (url.port !== '' && url.port !== '443') {
    fail('invalid_source', `${label} must not specify a non-default port.`);
  }
  return `https://${url.hostname}`;
}

function rejectShareMaterial(value: unknown, path: string): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectShareMaterial(item, `${path}[${String(index)}]`));
    return;
  }
  for (const key of Object.keys(value)) {
    const lowered = key.toLowerCase();
    if (lowered.includes('share') || lowered === 'reporturl' || lowered === 'hostedurl') {
      fail('invalid_source', 'Decloak evidence must not depend on a hosted share or report link.');
    }
    rejectShareMaterial((value as Record<string, unknown>)[key], `${path}.${key}`);
  }
}

function parseInput(bytes: Uint8Array): { readonly artifact: ParsedArtifact; readonly inputSha256: string } {
  if (!(bytes instanceof Uint8Array) || types.isProxy(bytes)) {
    fail('invalid_input', 'Decloak evidence must be exact source bytes.');
  }
  if (bytes.byteLength > MAX_DECLOAK_INPUT_BYTES) {
    fail('input_too_large', `Decloak evidence exceeds ${MAX_DECLOAK_INPUT_BYTES} bytes.`);
  }
  let inputSha256: string;
  try {
    inputSha256 = sha256Bytes(bytes);
  } catch (error) {
    if (error instanceof RangeError) {
      fail('input_too_large', `Decloak evidence exceeds ${MAX_DECLOAK_INPUT_BYTES} bytes.`);
    }
    fail('invalid_input', 'Decloak input must be an ordinary Uint8Array or Buffer.');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('invalid_utf8', 'Decloak evidence is not valid UTF-8.');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text) as unknown;
  } catch {
    fail('invalid_json', 'Decloak evidence is not valid JSON.');
  }
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) {
    fail('invalid_source', 'Decloak evidence root must be an object.');
  }
  rejectShareMaterial(decoded, 'root');
  const root = decoded as Record<string, unknown>;
  if (root['schemaVersion'] !== DECLOAK_INPUT_SCHEMA_VERSION) {
    fail('unsupported_schema', `Only ${DECLOAK_INPUT_SCHEMA_VERSION} is supported.`);
  }
  const parsed = artifactSchema.safeParse(decoded);
  if (!parsed.success) {
    fail('invalid_source', 'Decloak scan evidence is invalid or contains unsupported fields.');
  }
  return { artifact: parsed.data, inputSha256 };
}

function parseConfig(input: DecloakAdapterConfig): ParsedConfig {
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) fail('invalid_input', 'Trusted Decloak adapter configuration is invalid.');
  validateHttpsOrigin(parsed.data.expectedOrigin, 'Trusted expected origin');
  if (!(parsed.data.collectedAt <= parsed.data.receivedAt)) {
    fail('invalid_input', 'Trusted Decloak collectedAt/receivedAt ordering is invalid.');
  }
  return parsed.data;
}

function optionalText(value: string | null | undefined): string | null {
  return value === undefined ? null : value;
}

function optionalNumber(value: number | null | undefined): number | null {
  return value === undefined ? null : value;
}

function severityCountsOf(
  counts: ParsedArtifact['scan']['findingCounts'],
): DecloakSeverityCounts {
  if (counts === undefined || counts === null) {
    return { critical: null, high: null, medium: null, low: null, info: null };
  }
  return {
    critical: counts.critical,
    high: counts.high,
    medium: counts.medium,
    low: counts.low,
    info: counts.info,
  };
}

function validateSemantics(artifact: ParsedArtifact, config: ParsedConfig): void {
  if (artifact.siteId !== config.expectedSiteId) {
    fail('configuration_mismatch', 'Decloak siteId does not match trusted adapter configuration.');
  }
  validateHttpsOrigin(artifact.origin, 'Artifact origin');
  if (artifact.origin !== config.expectedOrigin) {
    fail('configuration_mismatch', 'Decloak origin does not match trusted adapter configuration.');
  }
  const scanOrigin = httpsOriginOf(artifact.scan.url, 'Decloak scan URL');
  if (scanOrigin !== config.expectedOrigin) {
    fail('configuration_mismatch', 'Decloak scan URL origin does not match trusted adapter configuration.');
  }
  if (config.expectedScanId !== undefined && artifact.scan.id !== config.expectedScanId) {
    fail('configuration_mismatch', 'Decloak scan ID does not match trusted adapter configuration.');
  }
  if (artifact.scan.completedAt !== undefined && artifact.scan.completedAt !== null
      && artifact.scan.createdAt !== undefined && artifact.scan.createdAt !== null
      && artifact.scan.createdAt > artifact.scan.completedAt) {
    fail('invalid_source', 'Decloak scan timestamps are not ordered.');
  }
  const seen = new Set<string>();
  for (const finding of artifact.findings) {
    if (finding.scanId !== artifact.scan.id) {
      fail('invalid_source', 'Decloak finding scanId does not match the supplied scan.');
    }
    if (seen.has(finding.id)) {
      fail('invalid_source', 'Decloak findings contain a duplicate finding ID.');
    }
    seen.add(finding.id);
    if (finding.pageUrl !== undefined) {
      const pageOrigin = httpsOriginOf(finding.pageUrl, 'Decloak finding page URL');
      if (pageOrigin !== config.expectedOrigin) {
        fail('configuration_mismatch', 'Decloak finding page URL origin does not match trusted adapter configuration.');
      }
    }
  }
}

function summarizeFindings(
  findings: ParsedArtifact['findings'],
  scanId: string,
): DecloakFindingSummary[] {
  const groups = new Map<string, ParsedArtifact['findings'][number][]>();
  for (const finding of findings) {
    const current = groups.get(finding.checkId) ?? [];
    current.push(finding);
    groups.set(finding.checkId, current);
  }
  if (groups.size > MAX_DECLOAK_SUMMARIES) {
    fail('bound_exceeded', 'Decloak finding summaries exceed the accepted bound.');
  }
  return [...groups.entries()]
    .map(([checkId, rows]) => {
      const ordered = [...rows].sort((left, right) => asciiCompare(left.id, right.id));
      const first = ordered[0]!;
      const findingIds = ordered.map((row) => row.id);
      return {
        checkId,
        severity: first.severity,
        category: first.category,
        title: first.title,
        occurrenceCount: ordered.length,
        evidenceExcerpt: excerpt(first.evidence),
        samplePageUrl: first.pageUrl ?? null,
        findingIds,
        provenanceRef: 'decloak.summary:' + hashCanonicalJson({ scanId, checkId, findingIds }),
      };
    })
    .sort((left, right) => {
      const rank = severityRank(left.severity) - severityRank(right.severity);
      if (rank !== 0) return rank;
      return asciiCompare(left.checkId, right.checkId);
    });
}

function findingsComplete(artifact: ParsedArtifact): boolean {
  if (artifact.pagination === undefined) return true;
  return artifact.pagination.totalPages <= 1
    && artifact.pagination.total === artifact.findings.length;
}

/** Adapt already-normalized Decloak scan and findings bytes under trusted configuration. */
export function adaptDecloakScanEvidence(
  bytes: Uint8Array,
  trustedConfig: DecloakAdapterConfig,
): DecloakAdaptationResult {
  const { artifact, inputSha256 } = parseInput(bytes);
  const config = parseConfig(trustedConfig);
  validateSemantics(artifact, config);
  const summaries = summarizeFindings(artifact.findings, artifact.scan.id);
  const complete = findingsComplete(artifact);
  const scanRef = 'decloak.scan:' + hashCanonicalJson({
    scanId: artifact.scan.id,
    origin: artifact.origin,
    siteId: artifact.siteId,
  });
  const findingsRef = 'decloak.findings:' + hashCanonicalJson({
    scanId: artifact.scan.id,
    findingIds: artifact.findings.map((finding) => finding.id).sort(asciiCompare),
  });
  const collectionRef = 'decloak.collection:' + hashCanonicalJson({
    algorithm: 'gas-decloak-security-posture-v1',
    scope: config.scope,
    providerConnectionId: config.providerConnectionId,
    trustedSiteId: config.expectedSiteId,
    trustedOrigin: config.expectedOrigin,
    scanId: artifact.scan.id,
    inputSha256,
    collectedAt: config.collectedAt,
    receivedAt: config.receivedAt,
  });
  const result: DecloakAdaptationResult = {
    providerId: DECLOAK_PROVIDER_ID,
    adapterId: DECLOAK_ADAPTER_ID,
    adapterVersion: DECLOAK_MAPPING_VERSION,
    sourceSchemaId: DECLOAK_SOURCE_SCHEMA_ID,
    sourceSchemaVersion: DECLOAK_SOURCE_SCHEMA_VERSION,
    inputSha256,
    scanId: artifact.scan.id,
    siteId: artifact.siteId,
    origin: artifact.origin,
    scanUrl: artifact.scan.url,
    status: 'complete',
    score: optionalNumber(artifact.scan.score),
    grade: optionalText(artifact.scan.grade),
    createdAt: optionalText(artifact.scan.createdAt),
    completedAt: optionalText(artifact.scan.completedAt),
    severityCounts: severityCountsOf(artifact.scan.findingCounts),
    findingCount: complete ? artifact.findings.length : (artifact.pagination?.total ?? null),
    findingsComplete: complete,
    summaries,
    provenance: { scanRef, findingsRef, collectionRef },
    availability: config.availability,
  };
  verifiedWindows.set(result, structuredClone(result) as DecloakAdaptationResult);
  return result;
}

export function validateDecloakWindow(result: DecloakAdaptationResult): DecloakAdaptationResult {
  if (result === null || typeof result !== 'object') {
    fail('invalid_output', 'Decloak adapted evidence is not a current verified local window.');
  }
  const snapshot = verifiedWindows.get(result);
  if (snapshot === undefined) {
    fail('invalid_output', 'Decloak adapted evidence is not a current verified local window.');
  }
  return structuredClone(snapshot) as DecloakAdaptationResult;
}

export const NULL_DECLOAK_SEVERITY_COUNTS: DecloakSeverityCounts = Object.freeze({
  critical: null,
  high: null,
  medium: null,
  low: null,
  info: null,
});
