import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { z } from 'zod';
import {
  adaptDecloakScanEvidence,
  DECLOAK_ADAPTER_ID,
  DECLOAK_MAPPING_VERSION,
  DECLOAK_SOURCE_SCHEMA_ID,
  DECLOAK_SOURCE_SCHEMA_VERSION,
  MAX_DECLOAK_INPUT_BYTES,
  NULL_DECLOAK_SEVERITY_COUNTS,
  validateDecloakWindow,
  type DecloakAdapterConfig,
  type DecloakFindingSummary,
  type DecloakSeverityCounts,
} from '../adapters/decloak.js';
import {
  adaptDomscanSidecarEvidence,
  DOMSCAN_ADAPTER_ID,
  DOMSCAN_MAPPING_VERSION,
  DOMSCAN_SOURCE_SCHEMA_ID,
  DOMSCAN_SOURCE_SCHEMA_VERSION,
  MAX_DOMSCAN_INPUT_BYTES,
  validateDomscanWindow,
  type DomscanAdapterConfig,
  type DomscanClassification,
  type DomscanEndpoint,
} from '../adapters/domscan.js';
import {
  adaptWqtNormalizedEvidence,
  MAX_WQT_NORMALIZED_BYTES,
  WQT_ADAPTER_ID,
  type WqtAdapterConfig,
  type WqtProviderId,
} from '../adapters/wqt.js';
import { identifier, scope as scopeSchema, timestamp } from '../contracts/primitives.js';
import type { Contract } from '../contracts/wire.js';
import { hashCanonicalJson } from '../lib/canonical-json.js';
import type { CollectionBatch, Scope } from '../persistence/repository.js';
import { requireTenantContext, type TenantContext } from '../persistence/tenant-context.js';

/**
 * Application-local Site Audit Brief over accepted WQT minor3, DomScan
 * sidecar facts, and optional Decloak Security Posture evidence. This is not
 * a canonical wire schema, scored health grade, customer-delivery artifact,
 * or new trusted source.
 */
export const SITE_AUDIT_BRIEF_VERSION = 'site-audit-brief.v1' as const;
export const MAX_SITE_AUDIT_BRIEF_JSON_BYTES = 750_000;
export const MAX_SITE_AUDIT_BRIEF_HTML_BYTES = 1_500_000;
export const MAX_SITE_AUDIT_BRIEF_FACTS = 2_048;
export const MAX_SITE_AUDIT_BRIEF_SELECTIONS = 3;
export const MAX_SITE_AUDIT_BRIEF_PACKAGE_BYTES = 3_000_000;
const MAX_EXCERPT = 240;

export const SITE_AUDIT_BRIEF_LIMITATIONS = Object.freeze([
  'LDW internal review only: not approved for customer delivery, automated action, or a technical health grade.',
  'WQT SiteOne/Lighthouse values, DomScan classifications, and Decloak score/grade/finding counts are source observations, not LDW severity, priority, ranking impact, or a combined score.',
  'DomScan sourceNative.agentReadinessScore is integrity material only and is never promoted into a G.A.S. observation or brief score.',
  'Decloak Security Posture is optional source evidence. Omitted or unavailable Decloak keeps null score, grade, and severity counts; hosted share links are never used.',
  'Missing, unavailable, not_supplied, not_detected, unknown, and not_applicable states are never coerced to numeric zero or a passed audit.',
  'Source timestamps are labeled by family and are not independently verified as one synchronized measurement window.',
  'Human-selected items are review choices, not automatic ranking, recommendation, or remediation.',
] as const);

export type SiteAuditBriefErrorCode =
  | 'invalid_input'
  | 'scope_mismatch'
  | 'target_mismatch'
  | 'source_mismatch'
  | 'unavailable_selection'
  | 'ambiguous_selection'
  | 'unknown_selection'
  | 'bound_exceeded'
  | 'not_ready'
  | 'invalid_output';

export class SiteAuditBriefError extends Error {
  override name = 'SiteAuditBriefError';

  constructor(
    readonly code: SiteAuditBriefErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type SiteAuditBriefFamily =
  | 'wqt.siteone'
  | 'wqt.lighthouse'
  | 'domscan.dns_security'
  | 'domscan.agent_readiness'
  | 'decloak.security_posture';

export type SiteAuditBriefSourceState =
  | 'supplied'
  | 'not_supplied'
  | 'unavailable'
  | 'expired'
  | 'deleted';

export type SiteAuditBriefReadiness = 'ready' | 'limited' | 'not_ready';

export interface SiteAuditBriefSelection {
  readonly family: SiteAuditBriefFamily;
  readonly code: string;
}

export interface SiteAuditBriefEvidenceRef {
  readonly collectionId: string;
  readonly sourceId: string | null;
  readonly observationIds: readonly string[];
}

export interface SiteAuditBriefFact {
  readonly family: SiteAuditBriefFamily;
  readonly code: string;
  readonly sourceKey: string;
  readonly kind: string;
  readonly label: string | null;
  readonly sourceStatus: string | null;
  readonly sourceMode: string | null;
  readonly classification: string | null;
  readonly value: Contract<'observationValue'>;
  readonly sourceFacts: readonly Readonly<{
    id: string;
    valueType: string;
    value: number | string | boolean | null;
    unit: string | null;
  }>[];
  readonly evidence: SiteAuditBriefEvidenceRef;
}

export interface SiteAuditBriefSource {
  readonly family: SiteAuditBriefFamily;
  readonly state: SiteAuditBriefSourceState;
  readonly limitation: string | null;
  readonly providerId: string;
  readonly adapterId: string | null;
  readonly adapterVersion: string | null;
  readonly sourceSchemaId: string | null;
  readonly sourceSchemaVersion: string | null;
  readonly methodId: string | null;
  readonly inputSha256: string | null;
  readonly collectionId: string | null;
  readonly sourceSiteId: string | null;
  readonly sourceTarget: string | null;
  readonly observedAt: string | null;
  readonly sourceReportedAt: string | null;
  readonly sourceVersion: string | null;
  readonly observationCount: number | null;
}

export interface SiteAuditBriefSecurityPosture {
  readonly family: 'decloak.security_posture';
  readonly state: SiteAuditBriefSourceState;
  readonly limitation: string | null;
  readonly scanId: string | null;
  readonly score: number | null;
  readonly grade: string | null;
  readonly severityCounts: DecloakSeverityCounts;
  readonly findingCount: number | null;
  readonly findingsComplete: boolean | null;
  readonly summaries: readonly DecloakFindingSummary[];
  readonly provenance: Readonly<{
    scanRef: string;
    findingsRef: string;
    collectionRef: string;
  }> | null;
}

export interface SiteAuditBrief {
  readonly version: typeof SITE_AUDIT_BRIEF_VERSION;
  readonly id: string;
  readonly classification: 'ldw_internal';
  readonly scope: Scope;
  readonly target: string;
  readonly generatedAt: string;
  readonly readiness: SiteAuditBriefReadiness;
  readonly sources: readonly SiteAuditBriefSource[];
  readonly facts: readonly SiteAuditBriefFact[];
  readonly selected: readonly SiteAuditBriefFact[];
  readonly securityPosture: SiteAuditBriefSecurityPosture;
  readonly missingness: readonly string[];
  readonly limitations: readonly string[];
  readonly humanReviewRequired: true;
  readonly noAutomaticAction: true;
}

export interface SiteAuditBriefPackageFile {
  readonly role: 'site_audit_brief_json' | 'site_audit_brief_html' | 'package_manifest';
  readonly filename: string;
  readonly classification: 'ldw_internal';
  readonly content: string;
  readonly sha256: string;
  readonly byteCount: number;
}

export interface SiteAuditBriefPackage {
  readonly brief: SiteAuditBrief;
  readonly files: readonly SiteAuditBriefPackageFile[];
  readonly manifestJson: string;
}

interface WqtSourceInput {
  readonly normalizedBytes: Uint8Array;
  readonly trustedConfig: WqtAdapterConfig;
}

interface DomscanSourceInput {
  readonly sidecarBytes: Uint8Array;
  readonly trustedConfig: DomscanAdapterConfig;
}

interface DecloakSourceInput {
  readonly evidenceBytes: Uint8Array;
  readonly trustedConfig: DecloakAdapterConfig;
}

export interface SiteAuditBriefRequest {
  readonly version: typeof SITE_AUDIT_BRIEF_VERSION;
  readonly scope: Scope;
  readonly target: string;
  readonly generatedAt: string;
  readonly wqt?: WqtSourceInput;
  readonly domscanDns?: DomscanSourceInput;
  readonly domscanAgent?: DomscanSourceInput;
  readonly decloak?: DecloakSourceInput;
  readonly selections?: readonly SiteAuditBriefSelection[];
}

const verifiedBriefs = new WeakMap<SiteAuditBrief, SiteAuditBrief>();

const familySchema = z.enum([
  'wqt.siteone',
  'wqt.lighthouse',
  'domscan.dns_security',
  'domscan.agent_readiness',
  'decloak.security_posture',
]);

const selectionSchema = z.strictObject({
  family: familySchema,
  code: z.string().min(1).max(16_384).regex(/\S/),
});

function fail(code: SiteAuditBriefErrorCode, message: string): never {
  throw new SiteAuditBriefError(code, message);
}

function excerpt(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const compact = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (compact.length <= MAX_EXCERPT) return compact || null;
  let end = MAX_EXCERPT;
  const before = compact.charCodeAt(end - 1);
  const after = compact.charCodeAt(end);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
  return compact.slice(0, end) + '…';
}

function canonicalHttpsOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('invalid_input', 'Site audit brief target must be a canonical HTTPS origin.');
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== ''
      || (url.port !== '' && url.port !== '443')
      || (url.pathname !== '' && url.pathname !== '/')
      || url.search !== '' || url.hash !== ''
      || value !== `https://${url.hostname}`) {
    fail('invalid_input', 'Site audit brief target must be a canonical HTTPS origin.');
  }
  return value;
}

function assertPlainRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)) {
    fail('invalid_input', `${label} must be a plain data record.`);
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    fail('invalid_input', `${label} must be a plain data record.`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') fail('invalid_input', `${label} must not contain symbol keys.`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined
        || descriptor.enumerable !== true) {
      fail('invalid_input', `${label} must use enumerable data properties only.`);
    }
  }
}

function copyBytes(value: unknown, maximum: number, label: string): Uint8Array {
  if (!(value instanceof Uint8Array) || types.isProxy(value)) {
    fail('invalid_input', `${label} must be exact source bytes.`);
  }
  if (value.byteLength > maximum) fail('bound_exceeded', `${label} exceeds the accepted byte bound.`);
  return Uint8Array.from(value);
}

function cloneConfig<T>(value: T, label: string): T {
  try {
    return structuredClone(value);
  } catch {
    fail('invalid_input', `${label} must be cloneable local data.`);
  }
}

function scopesEqual(left: Scope, right: Scope): boolean {
  return left.tenantId === right.tenantId
    && left.siteId === right.siteId
    && left.siteScopeRevisionId === right.siteScopeRevisionId;
}

function readableOrHashedIdentifier(prefix: string, key: string): string {
  const candidate = `${prefix}:${key}`;
  if (identifier.safeParse(candidate).success) return candidate;
  return `${prefix}:sha256:${hashCanonicalJson({ key })}`;
}

function asciiCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function availabilityState(
  availability: Contract<'sourceRecord'>['availability'],
): SiteAuditBriefSourceState {
  switch (availability.state) {
    case 'available':
      return 'supplied';
    case 'unavailable':
      return 'unavailable';
    case 'expired':
      return 'expired';
    case 'deleted':
      return 'deleted';
    default: {
      const exhaustive: never = availability;
      return exhaustive;
    }
  }
}

function availabilityLimitation(
  availability: Contract<'sourceRecord'>['availability'],
): string | null {
  switch (availability.state) {
    case 'available':
      return null;
    case 'unavailable':
    case 'expired':
    case 'deleted':
      return excerpt(availability.reason);
    default: {
      const exhaustive: never = availability;
      return exhaustive;
    }
  }
}

function flattenObservations(batches: readonly CollectionBatch[]): CollectionBatch['observations'] {
  return batches.flatMap((batch) => batch.observations);
}

function observationIdsFor(
  observations: CollectionBatch['observations'],
  metricId: string,
  surface: string,
): { sourceId: string | null; observationIds: string[] } {
  const matches = observations.filter((item) =>
    item.record.cohort.context.metric.id === metricId
    && item.record.cohort.context.dimensions.surface === surface);
  return {
    sourceId: matches[0]?.sourceId ?? null,
    observationIds: matches.map((item) => item.record.id),
  };
}

function observedNumber(value: number | null, missingReason: string): Contract<'observationValue'> {
  if (value === null) return { state: 'unknown', reason: missingReason };
  return { state: 'observed', value: { type: 'number', value } };
}

function observedText(value: string | null, missingReason: string): Contract<'observationValue'> {
  if (value === null || value.length < 1 || !/\S/.test(value)) {
    return { state: 'unknown', reason: missingReason };
  }
  return { state: 'observed', value: { type: 'text', value } };
}

function lighthouseScoreValue(
  scoreDisplayMode: string | null | undefined,
  score: number | null | undefined,
): Contract<'observationValue'> {
  if (scoreDisplayMode === 'binary' || scoreDisplayMode === 'numeric') {
    if (typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1) {
      return { state: 'observed', value: { type: 'number', value: score } };
    }
    return { state: 'unknown', reason: 'Lighthouse scored mode is missing a bounded 0–1 source score.' };
  }
  return {
    state: 'not_applicable',
    reason: 'Lighthouse source score is unscored unless scoreDisplayMode is binary or numeric.',
  };
}

function classificationValue(classification: DomscanClassification): Contract<'observationValue'> {
  switch (classification) {
    case 'present':
    case 'absent':
      return { state: 'observed', value: { type: 'text', value: classification } };
    case 'not_applicable':
      return {
        state: 'not_applicable',
        reason: 'DomScan sidecar reports not_applicable classification for this bounded check or signal.',
      };
    case 'not_detected':
      return {
        state: 'unknown',
        reason: 'DomScan sidecar reports not_detected; this is a bounded method finding, not observed absence.',
      };
    case 'unknown':
      return { state: 'unknown', reason: 'DomScan sidecar reports unknown classification.' };
    case 'inconclusive':
      return { state: 'unknown', reason: 'DomScan sidecar reports inconclusive classification.' };
    default: {
      const exhaustive: never = classification;
      return exhaustive;
    }
  }
}

function notSuppliedSource(family: SiteAuditBriefFamily, providerId: string): SiteAuditBriefSource {
  return {
    family,
    state: 'not_supplied',
    limitation: 'Source artifact was not supplied for this brief.',
    providerId,
    adapterId: null,
    adapterVersion: null,
    sourceSchemaId: null,
    sourceSchemaVersion: null,
    methodId: null,
    inputSha256: null,
    collectionId: null,
    sourceSiteId: null,
    sourceTarget: null,
    observedAt: null,
    sourceReportedAt: null,
    sourceVersion: null,
    observationCount: null,
  };
}

function parseRequest(input: unknown): SiteAuditBriefRequest {
  assertPlainRecord(input, 'Site audit brief request');
  const allowed = new Set([
    'version', 'scope', 'target', 'generatedAt', 'wqt', 'domscanDns', 'domscanAgent', 'decloak', 'selections',
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('invalid_input', 'Site audit brief request contains an unknown field.');
  }
  if (input.version !== SITE_AUDIT_BRIEF_VERSION) {
    fail('invalid_input', 'Site audit brief request version is unsupported.');
  }
  const scope = scopeSchema.safeParse(input.scope);
  if (!scope.success) fail('invalid_input', 'Site audit brief scope is invalid.');
  if (typeof input.target !== 'string') fail('invalid_input', 'Site audit brief target is invalid.');
  const target = canonicalHttpsOrigin(input.target);
  const generatedAt = timestamp.safeParse(input.generatedAt);
  if (!generatedAt.success) fail('invalid_input', 'Site audit brief generatedAt is invalid.');

  const selections = input.selections === undefined ? [] : input.selections;
  if (!Array.isArray(selections) || types.isProxy(selections)
      || selections.length > MAX_SITE_AUDIT_BRIEF_SELECTIONS) {
    fail('invalid_input', 'Site audit brief supports zero to three human-selected exact source observations.');
  }
  const parsedSelections: SiteAuditBriefSelection[] = [];
  const seen = new Set<string>();
  for (const item of selections) {
    const parsed = selectionSchema.safeParse(item);
    if (!parsed.success) fail('invalid_input', 'Site audit brief selection must be an exact family/code pair.');
    const key = parsed.data.family + ':' + parsed.data.code;
    if (seen.has(key)) fail('invalid_input', 'Site audit brief selection contains a duplicate source observation.');
    seen.add(key);
    parsedSelections.push(parsed.data);
  }

  const request: {
    version: typeof SITE_AUDIT_BRIEF_VERSION;
    scope: Scope;
    target: string;
    generatedAt: string;
    wqt?: WqtSourceInput;
    domscanDns?: DomscanSourceInput;
    domscanAgent?: DomscanSourceInput;
    decloak?: DecloakSourceInput;
    selections: readonly SiteAuditBriefSelection[];
  } = {
    version: SITE_AUDIT_BRIEF_VERSION,
    scope: scope.data,
    target,
    generatedAt: generatedAt.data,
    selections: parsedSelections,
  };

  if (input.wqt !== undefined) {
    assertPlainRecord(input.wqt, 'Site audit brief WQT input');
    if (Object.keys(input.wqt).sort().join(',') !== 'normalizedBytes,trustedConfig') {
      fail('invalid_input', 'Site audit brief WQT input must contain exact bytes and trusted config.');
    }
    request.wqt = {
      normalizedBytes: copyBytes(input.wqt.normalizedBytes, MAX_WQT_NORMALIZED_BYTES, 'WQT normalized evidence'),
      trustedConfig: cloneConfig(input.wqt.trustedConfig as WqtAdapterConfig, 'WQT trusted config'),
    };
  }
  if (input.domscanDns !== undefined) {
    request.domscanDns = parseDomscanInput(input.domscanDns, 'dns_security');
  }
  if (input.domscanAgent !== undefined) {
    request.domscanAgent = parseDomscanInput(input.domscanAgent, 'agent_readiness');
  }
  if (input.decloak !== undefined) {
    request.decloak = parseDecloakInput(input.decloak);
  }
  if (request.wqt === undefined && request.domscanDns === undefined
      && request.domscanAgent === undefined && request.decloak === undefined) {
    fail('not_ready', 'Site audit brief requires at least one accepted WQT, DomScan, or Decloak source.');
  }
  return request;
}

function parseDecloakInput(value: unknown): DecloakSourceInput {
  assertPlainRecord(value, 'Site audit brief Decloak input');
  if (Object.keys(value).sort().join(',') !== 'evidenceBytes,trustedConfig') {
    fail('invalid_input', 'Site audit brief Decloak input must contain exact bytes and trusted config.');
  }
  return {
    evidenceBytes: copyBytes(value.evidenceBytes, MAX_DECLOAK_INPUT_BYTES, 'Decloak scan evidence'),
    trustedConfig: cloneConfig(value.trustedConfig as DecloakAdapterConfig, 'Decloak trusted config'),
  };
}

function parseDomscanInput(value: unknown, endpoint: DomscanEndpoint): DomscanSourceInput {
  assertPlainRecord(value, `Site audit brief DomScan ${endpoint} input`);
  if (Object.keys(value).sort().join(',') !== 'sidecarBytes,trustedConfig') {
    fail('invalid_input', 'Site audit brief DomScan input must contain exact bytes and trusted config.');
  }
  return {
    sidecarBytes: copyBytes(value.sidecarBytes, MAX_DOMSCAN_INPUT_BYTES, `DomScan ${endpoint} sidecar`),
    trustedConfig: cloneConfig(value.trustedConfig as DomscanAdapterConfig, `DomScan ${endpoint} trusted config`),
  };
}

function bindScope(
  request: SiteAuditBriefRequest,
  tenantId: string,
  configScope: Scope,
  configTarget: string,
  label: string,
): void {
  if (request.scope.tenantId !== tenantId || !scopesEqual(request.scope, configScope)) {
    fail('scope_mismatch', `${label} does not match the trusted tenant/site/scope.`);
  }
  if (configTarget !== request.target) {
    fail('target_mismatch', `${label} does not match the trusted HTTPS origin.`);
  }
}

interface WqtArtifactView {
  schemaMinorVersion: number;
  siteId: string;
  target: string;
  sources: {
    siteone: {
      version: string | null;
      executedAt: string | null;
      overallScore: number | null;
      categoryScores: Array<{ code: string; name: string | null; score: number | null }>;
      observations: Array<{
        code: string;
        sourceStatus?: string | null;
        message?: string | null;
        facts?: Array<{
          id: string;
          valueType: 'number' | 'text' | 'boolean';
          value: number | string | boolean | null;
          unit?: string;
        }>;
      }>;
    };
    lighthouse: {
      version: string;
      fetchTime: string | null;
      categoryScores: Array<{ id: string; title: string | null; score: number | null }>;
      observations: Array<{
        code: string;
        title?: string | null;
        scoreDisplayMode?: string | null;
        score?: number | null;
        displayValue?: string | null;
      }>;
    };
  };
}

function collectWqtFacts(
  artifact: WqtArtifactView,
  config: WqtAdapterConfig,
  collections: readonly [{ collectionId: string; batches: readonly CollectionBatch[] }, { collectionId: string; batches: readonly CollectionBatch[] }],
): { sources: SiteAuditBriefSource[]; facts: SiteAuditBriefFact[]; missingness: string[] } {
  const siteone = collections[0];
  const lighthouse = collections[1];
  const siteoneObs = flattenObservations(siteone.batches);
  const lighthouseObs = flattenObservations(lighthouse.batches);
  const sources: SiteAuditBriefSource[] = [];
  const facts: SiteAuditBriefFact[] = [];
  const missingness: string[] = [];

  const providers: readonly WqtProviderId[] = ['siteone', 'lighthouse'];
  for (const provider of providers) {
    const family: SiteAuditBriefFamily = provider === 'siteone' ? 'wqt.siteone' : 'wqt.lighthouse';
    const collection = provider === 'siteone' ? siteone : lighthouse;
    const availability = config.availability[provider];
    const source = artifact.sources[provider];
    const supplied = availability.state === 'available';
    sources.push({
      family,
      state: availabilityState(availability),
      limitation: availabilityLimitation(availability),
      providerId: provider,
      adapterId: WQT_ADAPTER_ID,
      adapterVersion: collection.batches[0]?.collection.adapter.version ?? null,
      sourceSchemaId: collection.batches[0]?.collection.sourceSchema.id ?? null,
      sourceSchemaVersion: collection.batches[0]?.collection.sourceSchema.version ?? null,
      methodId: collection.batches[0]?.collection.method.id ?? null,
      inputSha256: null,
      collectionId: collection.collectionId,
      sourceSiteId: artifact.siteId,
      sourceTarget: artifact.target,
      observedAt: config.timing.observedAt,
      sourceReportedAt: provider === 'siteone'
        ? excerpt(artifact.sources.siteone.executedAt)
        : excerpt(artifact.sources.lighthouse.fetchTime),
      sourceVersion: source.version,
      observationCount: supplied
        ? (provider === 'siteone'
          ? artifact.sources.siteone.observations.length
          : artifact.sources.lighthouse.observations.length)
        : null,
    });
    if (!supplied) {
      missingness.push(`${family} is ${availability.state}; source observations are not verified.`);
    }
  }

  if (config.availability.siteone.state === 'available') {
    const overallSurface = readableOrHashedIdentifier('wqt.surface', 'overall:overall');
    const overallEvidence = observationIdsFor(siteoneObs, 'wqt-siteone-overall-score', overallSurface);
    facts.push({
      family: 'wqt.siteone',
      code: 'overall',
      sourceKey: 'overall',
      kind: 'overall_score',
      label: 'SiteOne overall source score',
      sourceStatus: null,
      sourceMode: null,
      classification: null,
      value: observedNumber(
        artifact.sources.siteone.overallScore,
        'SiteOne overall source score is missing.',
      ),
      sourceFacts: [],
      evidence: { collectionId: siteone.collectionId, ...overallEvidence },
    });
    if (artifact.sources.siteone.overallScore === null) {
      missingness.push('SiteOne overall source score is unknown.');
    }
    for (const category of [...artifact.sources.siteone.categoryScores].sort((a, b) => a.code.localeCompare(b.code))) {
      const surface = readableOrHashedIdentifier('wqt.surface', `category:${category.code}`);
      const evidence = observationIdsFor(siteoneObs, 'wqt-siteone-category-score', surface);
      facts.push({
        family: 'wqt.siteone',
        code: category.code,
        sourceKey: category.code,
        kind: 'category_score',
        label: excerpt(category.name),
        sourceStatus: null,
        sourceMode: null,
        classification: null,
        value: observedNumber(category.score, 'SiteOne category source score is missing.'),
        sourceFacts: [],
        evidence: { collectionId: siteone.collectionId, ...evidence },
      });
      if (category.score === null) missingness.push(`SiteOne category ${category.code} score is unknown.`);
    }

    const findingCounts = new Map<string, number>();
    for (const item of artifact.sources.siteone.observations) {
      findingCounts.set(item.code, (findingCounts.get(item.code) ?? 0) + 1);
    }
    const findings = artifact.sources.siteone.observations.map((item) => {
      const sourceFacts = [...(item.facts ?? [])].sort((left, right) => asciiCompare(left.id, right.id));
      const duplicateCode = (findingCounts.get(item.code) ?? 0) > 1;
      const variantDigest = duplicateCode
        ? hashCanonicalJson({
          code: item.code,
          message: item.message,
          factDescriptors: sourceFacts.map((fact) => ({
            id: fact.id,
            valueType: fact.valueType,
            ...(fact.unit === undefined ? {} : { unit: fact.unit }),
          })),
        })
        : null;
      return {
        item,
        sourceFacts,
        sourceKey: variantDigest === null ? item.code : `${item.code}:variant:${variantDigest}`,
      };
    }).sort((left, right) => {
      if (left.item.code !== right.item.code) return left.item.code.localeCompare(right.item.code);
      return asciiCompare(left.sourceKey, right.sourceKey);
    });

    for (const finding of findings) {
      const surface = readableOrHashedIdentifier('wqt.surface', `finding:${finding.sourceKey}`);
      const evidence = observationIdsFor(siteoneObs, 'wqt-siteone-source-status', surface);
      facts.push({
        family: 'wqt.siteone',
        code: finding.item.code,
        sourceKey: finding.sourceKey,
        kind: 'finding',
        label: excerpt(finding.item.message),
        sourceStatus: excerpt(finding.item.sourceStatus),
        sourceMode: null,
        classification: null,
        value: observedText(
          finding.item.sourceStatus ?? null,
          'SiteOne finding source status is missing.',
        ),
        sourceFacts: finding.sourceFacts.map((fact) => ({
          id: fact.id,
          valueType: fact.valueType,
          value: fact.valueType === 'text' ? excerpt(fact.value as string | null) : fact.value,
          unit: fact.unit ?? null,
        })),
        evidence: { collectionId: siteone.collectionId, ...evidence },
      });
      if (finding.item.sourceStatus === undefined || finding.item.sourceStatus === null) {
        missingness.push(`SiteOne finding ${finding.sourceKey} status is unknown.`);
      }
      for (const fact of finding.sourceFacts) {
        if (fact.value === null) {
          missingness.push(`SiteOne fact ${finding.sourceKey}/${fact.id} is unknown.`);
        }
      }
    }
  }

  if (config.availability.lighthouse.state === 'available') {
    for (const category of [...artifact.sources.lighthouse.categoryScores].sort((a, b) => a.id.localeCompare(b.id))) {
      const surface = readableOrHashedIdentifier('wqt.surface', `category:${category.id}`);
      const evidence = observationIdsFor(lighthouseObs, 'wqt-lighthouse-category-score', surface);
      facts.push({
        family: 'wqt.lighthouse',
        code: category.id,
        sourceKey: category.id,
        kind: 'category_score',
        label: excerpt(category.title),
        sourceStatus: null,
        sourceMode: 'numeric',
        classification: null,
        value: observedNumber(category.score, 'Lighthouse category source score is missing.'),
        sourceFacts: [],
        evidence: { collectionId: lighthouse.collectionId, ...evidence },
      });
      if (category.score === null) {
        missingness.push(`Lighthouse category ${category.id} score is unknown.`);
      }
    }
    for (const audit of [...artifact.sources.lighthouse.observations].sort((a, b) => a.code.localeCompare(b.code))) {
      const surface = readableOrHashedIdentifier('wqt.surface', `audit:${audit.code}`);
      const evidence = observationIdsFor(lighthouseObs, 'wqt-lighthouse-audit-score', surface);
      const value = lighthouseScoreValue(audit.scoreDisplayMode, audit.score);
      facts.push({
        family: 'wqt.lighthouse',
        code: audit.code,
        sourceKey: audit.code,
        kind: 'audit',
        label: excerpt(audit.title),
        sourceStatus: excerpt(audit.displayValue),
        sourceMode: excerpt(audit.scoreDisplayMode),
        classification: null,
        value,
        sourceFacts: [],
        evidence: { collectionId: lighthouse.collectionId, ...evidence },
      });
      if (value.state !== 'observed') {
        missingness.push(`Lighthouse audit ${audit.code} is ${value.state}.`);
      }
    }
  }

  return { sources, facts, missingness };
}

function collectDomscanFacts(
  family: 'domscan.dns_security' | 'domscan.agent_readiness',
  endpoint: DomscanEndpoint,
  input: DomscanSourceInput,
): { source: SiteAuditBriefSource; facts: SiteAuditBriefFact[]; missingness: string[] } {
  const adapted = adaptDomscanSidecarEvidence(input.sidecarBytes, input.trustedConfig);
  const window = validateDomscanWindow(adapted);
  const collection = window.collection;
  const availability = input.trustedConfig.availability;
  const supplied = availability.state === 'available';
  const source: SiteAuditBriefSource = {
    family,
    state: availabilityState(availability),
    limitation: availabilityLimitation(availability),
    providerId: 'domscan',
    adapterId: DOMSCAN_ADAPTER_ID,
    adapterVersion: DOMSCAN_MAPPING_VERSION,
    sourceSchemaId: DOMSCAN_SOURCE_SCHEMA_ID,
    sourceSchemaVersion: DOMSCAN_SOURCE_SCHEMA_VERSION,
    methodId: collection.method.id,
    inputSha256: adapted.inputSha256,
    collectionId: adapted.collectionId,
    sourceSiteId: adapted.semantics.siteId,
    sourceTarget: adapted.semantics.artifactOrigin,
    observedAt: adapted.semantics.inputObservedAt,
    sourceReportedAt: adapted.semantics.inputObservedAt,
    sourceVersion: null,
    observationCount: supplied ? window.rows.length : null,
  };
  const missingness: string[] = [];
  if (!supplied) {
    missingness.push(`${family} is ${availability.state}; source observations are not verified.`);
    return { source, facts: [], missingness };
  }

  const facts: SiteAuditBriefFact[] = [];
  for (const row of window.rows) {
    const metricId = endpoint === 'dns_security'
      ? 'domscan-dns-check-classification'
      : 'domscan-agent-signal-classification';
    const observationId = row.observationIds[metricId];
    const value = classificationValue(row.classification);
    facts.push({
      family,
      code: row.code,
      sourceKey: row.code,
      kind: endpoint === 'dns_security' ? 'dns_check' : 'agent_signal',
      label: row.code,
      sourceStatus: null,
      sourceMode: null,
      classification: row.classification,
      value,
      sourceFacts: [],
      evidence: {
        collectionId: adapted.collectionId,
        sourceId: row.sourceId,
        observationIds: observationId === undefined
          ? Object.values(row.observationIds)
          : [observationId, ...Object.values(row.observationIds).filter((id) => id !== observationId)],
      },
    });
    if (value.state !== 'observed') {
      missingness.push(`${family} ${row.code} is ${value.state}.`);
    }
  }
  return { source, facts, missingness };
}

function selectFacts(
  facts: readonly SiteAuditBriefFact[],
  sources: readonly SiteAuditBriefSource[],
  selections: readonly SiteAuditBriefSelection[],
): SiteAuditBriefFact[] {
  return selections.map((selection) => {
    const source = sources.find((item) => item.family === selection.family);
    if (source === undefined || source.state !== 'supplied') {
      fail('unavailable_selection', 'Site audit brief cannot select from a missing or unavailable source.');
    }
    const matches = facts.filter((fact) => fact.family === selection.family && fact.code === selection.code);
    if (matches.length === 0) fail('unknown_selection', 'Site audit brief selection was not found in accepted evidence.');
    if (matches.length !== 1) fail('ambiguous_selection', 'Site audit brief selection is ambiguous in accepted evidence.');
    return matches[0]!;
  });
}

function notSuppliedDecloakPosture(): SiteAuditBriefSecurityPosture {
  return {
    family: 'decloak.security_posture',
    state: 'not_supplied',
    limitation: 'Decloak security posture source was not supplied.',
    scanId: null,
    score: null,
    grade: null,
    severityCounts: NULL_DECLOAK_SEVERITY_COUNTS,
    findingCount: null,
    findingsComplete: null,
    summaries: [],
    provenance: null,
  };
}

function unavailableDecloakPosture(
  state: SiteAuditBriefSourceState,
  limitation: string | null,
): SiteAuditBriefSecurityPosture {
  return {
    family: 'decloak.security_posture',
    state,
    limitation,
    scanId: null,
    score: null,
    grade: null,
    severityCounts: NULL_DECLOAK_SEVERITY_COUNTS,
    findingCount: null,
    findingsComplete: null,
    summaries: [],
    provenance: null,
  };
}

function collectDecloakFacts(
  input: DecloakSourceInput,
): {
  source: SiteAuditBriefSource;
  facts: SiteAuditBriefFact[];
  missingness: string[];
  posture: SiteAuditBriefSecurityPosture;
} {
  const adapted = validateDecloakWindow(adaptDecloakScanEvidence(input.evidenceBytes, input.trustedConfig));
  const availability = input.trustedConfig.availability;
  const supplied = availability.state === 'available';
  const source: SiteAuditBriefSource = {
    family: 'decloak.security_posture',
    state: availabilityState(availability),
    limitation: availabilityLimitation(availability),
    providerId: 'decloak',
    adapterId: DECLOAK_ADAPTER_ID,
    adapterVersion: DECLOAK_MAPPING_VERSION,
    sourceSchemaId: DECLOAK_SOURCE_SCHEMA_ID,
    sourceSchemaVersion: DECLOAK_SOURCE_SCHEMA_VERSION,
    methodId: 'ldw-decloak-security-posture',
    inputSha256: adapted.inputSha256,
    collectionId: adapted.provenance.collectionRef,
    sourceSiteId: adapted.siteId,
    sourceTarget: adapted.origin,
    observedAt: adapted.completedAt,
    sourceReportedAt: adapted.completedAt,
    sourceVersion: null,
    observationCount: supplied ? adapted.summaries.length : null,
  };
  const missingness: string[] = [];
  if (!supplied) {
    missingness.push(`decloak.security_posture is ${availability.state}; source observations are not verified.`);
    return {
      source,
      facts: [],
      missingness,
      posture: unavailableDecloakPosture(availabilityState(availability), availabilityLimitation(availability)),
    };
  }

  const facts: SiteAuditBriefFact[] = [];
  const scoreValue = adapted.score === null
    ? { state: 'unknown' as const, reason: 'Decloak source score is missing.' }
    : { state: 'observed' as const, value: { type: 'number' as const, value: adapted.score } };
  facts.push({
    family: 'decloak.security_posture',
    code: 'score',
    sourceKey: 'score',
    kind: 'source_score',
    label: 'Decloak source security score',
    sourceStatus: null,
    sourceMode: null,
    classification: null,
    value: scoreValue,
    sourceFacts: [],
    evidence: {
      collectionId: adapted.provenance.collectionRef,
      sourceId: adapted.provenance.scanRef,
      observationIds: [adapted.provenance.scanRef],
    },
  });
  if (adapted.score === null) missingness.push('Decloak source score is unknown.');

  const gradeValue = adapted.grade === null
    ? { state: 'unknown' as const, reason: 'Decloak source grade is missing.' }
    : { state: 'observed' as const, value: { type: 'text' as const, value: adapted.grade } };
  facts.push({
    family: 'decloak.security_posture',
    code: 'grade',
    sourceKey: 'grade',
    kind: 'source_grade',
    label: 'Decloak source security grade',
    sourceStatus: null,
    sourceMode: null,
    classification: null,
    value: gradeValue,
    sourceFacts: [],
    evidence: {
      collectionId: adapted.provenance.collectionRef,
      sourceId: adapted.provenance.scanRef,
      observationIds: [adapted.provenance.scanRef],
    },
  });
  if (adapted.grade === null) missingness.push('Decloak source grade is unknown.');

  for (const severity of ['critical', 'high', 'medium', 'low', 'info'] as const) {
    const count = adapted.severityCounts[severity];
    facts.push({
      family: 'decloak.security_posture',
      code: `severity.${severity}`,
      sourceKey: `severity.${severity}`,
      kind: 'severity_count',
      label: `Decloak source ${severity} finding count`,
      sourceStatus: null,
      sourceMode: null,
      classification: null,
      value: count === null
        ? { state: 'unknown', reason: `Decloak source ${severity} finding count is missing.` }
        : { state: 'observed', value: { type: 'number', value: count } },
      sourceFacts: [],
      evidence: {
        collectionId: adapted.provenance.collectionRef,
        sourceId: adapted.provenance.scanRef,
        observationIds: [adapted.provenance.scanRef],
      },
    });
    if (count === null) missingness.push(`Decloak source ${severity} finding count is unknown.`);
  }

  for (const summary of adapted.summaries) {
    facts.push({
      family: 'decloak.security_posture',
      code: summary.checkId,
      sourceKey: summary.checkId,
      kind: 'finding_summary',
      label: summary.title,
      sourceStatus: summary.severity,
      sourceMode: summary.category,
      classification: null,
      value: { state: 'observed', value: { type: 'number', value: summary.occurrenceCount } },
      sourceFacts: [],
      evidence: {
        collectionId: adapted.provenance.collectionRef,
        sourceId: summary.provenanceRef,
        observationIds: [...summary.findingIds],
      },
    });
  }
  if (!adapted.findingsComplete) {
    missingness.push('Decloak findings page is incomplete; missing occurrence rows are not invented.');
  }

  return {
    source,
    facts,
    missingness,
    posture: {
      family: 'decloak.security_posture',
      state: 'supplied',
      limitation: null,
      scanId: adapted.scanId,
      score: adapted.score,
      grade: adapted.grade,
      severityCounts: adapted.severityCounts,
      findingCount: adapted.findingCount,
      findingsComplete: adapted.findingsComplete,
      summaries: adapted.summaries,
      provenance: adapted.provenance,
    },
  };
}

function readinessOf(sources: readonly SiteAuditBriefSource[]): SiteAuditBriefReadiness {
  const considered = sources.filter((source) =>
    !(source.family === 'decloak.security_posture' && source.state === 'not_supplied'));
  const supplied = considered.filter((source) => source.state === 'supplied');
  if (supplied.length === 0) return 'not_ready';
  if (considered.some((source) => source.state !== 'supplied')) return 'limited';
  return 'ready';
}

/** Compose a deterministic internal Site Audit Brief from accepted WQT, DomScan, and optional Decloak facts. */
export function composeSiteAuditBrief(
  context: TenantContext,
  requestInput: unknown,
): SiteAuditBrief {
  const tenantId = requireTenantContext(context);
  const request = parseRequest(requestInput);
  if (request.scope.tenantId !== tenantId) {
    fail('scope_mismatch', 'Site audit brief scope does not match the issued tenant context.');
  }

  const sources: SiteAuditBriefSource[] = [];
  const facts: SiteAuditBriefFact[] = [];
  const missingness: string[] = [];
  let securityPosture = notSuppliedDecloakPosture();

  if (request.wqt === undefined) {
    sources.push(notSuppliedSource('wqt.siteone', 'siteone'));
    sources.push(notSuppliedSource('wqt.lighthouse', 'lighthouse'));
    missingness.push('WQT normalized evidence was not supplied.');
  } else {
    bindScope(
      request,
      tenantId,
      request.wqt.trustedConfig.scope,
      request.wqt.trustedConfig.expectedTargetOrigin,
      'WQT trusted configuration',
    );
    const accepted = adaptWqtNormalizedEvidence(request.wqt.normalizedBytes, request.wqt.trustedConfig);
    const artifact = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(request.wqt.normalizedBytes)) as WqtArtifactView;
    if (artifact.schemaMinorVersion !== 3) {
      fail('invalid_input', 'Site audit brief requires accepted WQT minor3 semantics.');
    }
    const collected = collectWqtFacts(artifact, request.wqt.trustedConfig, [
      accepted.collections[0],
      accepted.collections[1],
    ]);
    for (const source of collected.sources) {
      sources.push({ ...source, inputSha256: accepted.inputSha256 });
    }
    facts.push(...collected.facts);
    missingness.push(...collected.missingness);
  }

  if (request.domscanDns === undefined) {
    sources.push(notSuppliedSource('domscan.dns_security', 'domscan'));
    missingness.push('DomScan dns_security sidecar was not supplied.');
  } else {
    if (request.domscanDns.trustedConfig.expectedEndpoint !== 'dns_security') {
      fail('source_mismatch', 'DomScan DNS input must use the dns_security endpoint.');
    }
    bindScope(
      request,
      tenantId,
      request.domscanDns.trustedConfig.scope,
      request.domscanDns.trustedConfig.expectedOrigin,
      'DomScan DNS trusted configuration',
    );
    const collected = collectDomscanFacts('domscan.dns_security', 'dns_security', request.domscanDns);
    sources.push(collected.source);
    facts.push(...collected.facts);
    missingness.push(...collected.missingness);
  }

  if (request.domscanAgent === undefined) {
    sources.push(notSuppliedSource('domscan.agent_readiness', 'domscan'));
    missingness.push('DomScan agent_readiness sidecar was not supplied.');
  } else {
    if (request.domscanAgent.trustedConfig.expectedEndpoint !== 'agent_readiness') {
      fail('source_mismatch', 'DomScan agent input must use the agent_readiness endpoint.');
    }
    bindScope(
      request,
      tenantId,
      request.domscanAgent.trustedConfig.scope,
      request.domscanAgent.trustedConfig.expectedOrigin,
      'DomScan agent trusted configuration',
    );
    const collected = collectDomscanFacts('domscan.agent_readiness', 'agent_readiness', request.domscanAgent);
    sources.push(collected.source);
    facts.push(...collected.facts);
    missingness.push(...collected.missingness);
  }

  if (request.decloak === undefined) {
    sources.push(notSuppliedSource('decloak.security_posture', 'decloak'));
    missingness.push('Decloak security posture source was not supplied.');
  } else {
    bindScope(
      request,
      tenantId,
      request.decloak.trustedConfig.scope,
      request.decloak.trustedConfig.expectedOrigin,
      'Decloak trusted configuration',
    );
    const collected = collectDecloakFacts(request.decloak);
    sources.push(collected.source);
    facts.push(...collected.facts);
    missingness.push(...collected.missingness);
    securityPosture = collected.posture;
  }

  if (facts.length > MAX_SITE_AUDIT_BRIEF_FACTS) {
    fail('bound_exceeded', 'Site audit brief exceeds the fact bound.');
  }

  const selected = selectFacts(facts, sources, request.selections ?? []);
  const readiness = readinessOf(sources);
  if (readiness === 'not_ready') {
    fail('not_ready', 'Site audit brief has no supplied available source.');
  }

  const body = {
    version: SITE_AUDIT_BRIEF_VERSION,
    classification: 'ldw_internal' as const,
    scope: request.scope,
    target: request.target,
    generatedAt: request.generatedAt,
    readiness,
    sources,
    facts,
    selected,
    securityPosture,
    missingness,
    limitations: [...SITE_AUDIT_BRIEF_LIMITATIONS],
    humanReviewRequired: true as const,
    noAutomaticAction: true as const,
  };
  const brief: SiteAuditBrief = {
    ...body,
    id: 'site-audit-brief:' + hashCanonicalJson(body),
  };
  const json = JSON.stringify(brief);
  if (Buffer.byteLength(json, 'utf8') > MAX_SITE_AUDIT_BRIEF_JSON_BYTES) {
    fail('bound_exceeded', 'Site audit brief exceeds the JSON output byte bound.');
  }
  verifiedBriefs.set(brief, structuredClone(brief) as SiteAuditBrief);
  return brief;
}

export function verifiedSiteAuditBriefSnapshot(brief: SiteAuditBrief): SiteAuditBrief {
  if (brief === null || typeof brief !== 'object') {
    fail('invalid_output', 'Site audit brief is not a current verified local composition.');
  }
  const snapshot = verifiedBriefs.get(brief);
  if (snapshot === undefined) {
    fail('invalid_output', 'Site audit brief is not a current verified local composition.');
  }
  return structuredClone(snapshot) as SiteAuditBrief;
}

export function serializeSiteAuditBriefJson(brief: SiteAuditBrief): string {
  const verified = verifiedSiteAuditBriefSnapshot(brief);
  const json = JSON.stringify(verified, null, 2) + '\n';
  if (Buffer.byteLength(json, 'utf8') > MAX_SITE_AUDIT_BRIEF_JSON_BYTES) {
    fail('bound_exceeded', 'Site audit brief JSON exceeds the output byte bound.');
  }
  return json;
}

function fileHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function packageFile(
  role: SiteAuditBriefPackageFile['role'],
  filename: string,
  content: string,
): SiteAuditBriefPackageFile {
  return {
    role,
    filename,
    classification: 'ldw_internal',
    content,
    sha256: fileHash(content),
    byteCount: Buffer.byteLength(content, 'utf8'),
  };
}

/** Assemble a deterministic internal JSON/HTML/manifest package from a verified brief. */
export function assembleSiteAuditBriefPackage(
  brief: SiteAuditBrief,
  html: string,
): SiteAuditBriefPackage {
  const verified = verifiedSiteAuditBriefSnapshot(brief);
  const json = serializeSiteAuditBriefJson(brief);
  if (typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > MAX_SITE_AUDIT_BRIEF_HTML_BYTES) {
    fail('bound_exceeded', 'Site audit brief HTML exceeds the output byte bound.');
  }
  const filesWithoutManifest = [
    packageFile('site_audit_brief_json', 'site-audit-brief.json', json),
    packageFile('site_audit_brief_html', 'site-audit-brief.html', html),
  ];
  const manifestBase = {
    version: SITE_AUDIT_BRIEF_VERSION,
    briefId: verified.id,
    classification: 'ldw_internal' as const,
    scope: verified.scope,
    target: verified.target,
    entries: filesWithoutManifest.map((file) => ({
      role: file.role,
      filename: file.filename,
      sha256: file.sha256,
      byteCount: file.byteCount,
      classification: file.classification,
    })),
  };
  const manifest = {
    ...manifestBase,
    id: 'site-audit-brief-package:' + hashCanonicalJson(manifestBase),
  };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  const files = [
    ...filesWithoutManifest,
    packageFile('package_manifest', 'package-manifest.json', manifestJson),
  ];
  const total = files.reduce((sum, file) => sum + file.byteCount, 0);
  if (total > MAX_SITE_AUDIT_BRIEF_PACKAGE_BYTES) {
    fail('bound_exceeded', 'Site audit brief package exceeds the total byte bound.');
  }
  return { brief, files, manifestJson };
}
