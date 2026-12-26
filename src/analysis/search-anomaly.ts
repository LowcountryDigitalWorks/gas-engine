import { z } from 'zod';
import { identifier, shortText, timestamp, version } from '../contracts/primitives.js';
import { hashCanonicalJson } from '../lib/canonical-json.js';

/**
 * Application-local bounded search-performance anomaly & source-discontinuity
 * detection profile (SEARCH-ANOMALY-001 / #103).
 *
 * Pure and deterministic: operates only on caller-supplied, already-sanitized
 * search observations. Never fetches provider data, never coerces missing rows
 * to zero, never creates incidents/recommendations, and never emits causal,
 * penalty, algorithm-update, or business-impact claims.
 */
export const SEARCH_ANOMALY_LIMITATIONS = Object.freeze([
  'Application-local deterministic candidate layer only: emits no incident, root cause, penalty, algorithm-update, or recovery claim.',
  'Missing, unreturned, or withheld search observations are never coerced to numeric zero.',
  'Known overlapping provider/reporting anomalies yield source_anomaly_possible and block strong site-performance interpretation.',
  'Contribution decomposition is strictly arithmetic over observed slices and preserves incomplete/anonymized query coverage.',
  'Output grants no remediation, publishing, alerting, or recommendation-creation authority.',
] as const);

export type SearchAnomalyErrorCode =
  | 'invalid_input'
  | 'duplicate_observation_date'
  | 'duplicate_anomaly_context'
  | 'duplicate_contribution_key';

export class SearchAnomalyError extends Error {
  override name = 'SearchAnomalyError';

  constructor(
    readonly code: SearchAnomalyErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!isoDateRegex.test(value)) return false;
  const [yearStr, monthStr, dayStr] = value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
  );
}

function isoDateToUtcMs(value: string): number {
  const [yearStr, monthStr, dayStr] = value.split('-');
  return Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr));
}

function utcDayOfWeek(value: string): number {
  return new Date(isoDateToUtcMs(value)).getUTCDay();
}

function listIsoDatesInclusive(startDate: string, endDate: string): string[] {
  const result: string[] = [];
  const startMs = isoDateToUtcMs(startDate);
  const endMs = isoDateToUtcMs(endDate);
  const dayMs = 86_400_000;
  for (let current = startMs; current <= endMs; current += dayMs) {
    const dt = new Date(current);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    result.push(`${y}-${m}-${d}`);
  }
  return result;
}

const wellFormedShortText = shortText.refine(
  (value) => value.isWellFormed(),
  'Text must contain well-formed UTF-16.',
);

const isoDateSchema = z.string().refine(isValidIsoDate, 'Expected valid calendar date (YYYY-MM-DD).');

const nonNegativeFiniteNumber = z
  .number()
  .finite()
  .min(0)
  .refine((value) => !Object.is(value, -0), 'Numeric value cannot be negative zero.');

const metricSchema = z.enum(['clicks', 'impressions', 'ctr', 'position']);
const baselineModeSchema = z.enum(['adjacent_comparable', 'day_of_week_matched', 'rolling_median_mad']);
const finalitySchema = z.enum(['final', 'preliminary', 'unknown']);
const coverageSchema = z.enum(['complete', 'partial', 'truncated', 'anonymized', 'unknown']);
const anomalyStatusSchema = z.enum(['active', 'investigating', 'resolved']);
const appliesConfidenceSchema = z.enum(['high', 'medium', 'low', 'unknown']);
const contributionDimensionSchema = z.enum(['page', 'query', 'device', 'country']);

const streamIdentitySchema = z.strictObject({
  providerId: identifier,
  propertyId: identifier,
  searchType: identifier,
  schemaVersion: version,
  method: identifier,
  dimensions: z.array(identifier).max(16),
  filters: z.array(wellFormedShortText).max(32),
});

const dailyObservationSchema = z.strictObject({
  date: isoDateSchema,
  value: nonNegativeFiniteNumber.nullable(),
  finality: finalitySchema,
  coverage: coverageSchema,
  stream: streamIdentitySchema,
});

const providerAnomalyIntervalSchema = z.strictObject({
  anomalyId: identifier,
  providerId: identifier,
  report: identifier,
  affectedMetrics: z.array(metricSchema).min(1).max(4),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  status: anomalyStatusSchema,
  dataRestored: z.boolean(),
  provenanceRef: wellFormedShortText,
  appliesConfidence: appliesConfidenceSchema,
  observedAt: timestamp,
});

const contributionSliceSchema = z.strictObject({
  dimension: contributionDimensionSchema,
  key: wellFormedShortText,
  baselineValue: nonNegativeFiniteNumber.nullable(),
  targetValue: nonNegativeFiniteNumber.nullable(),
  coverage: coverageSchema,
});

const policySchema = z.strictObject({
  id: identifier,
  version,
  metric: metricSchema,
  baselineMode: baselineModeSchema,
  minimumBaselineVolume: nonNegativeFiniteNumber,
  minimumAbsoluteDelta: nonNegativeFiniteNumber,
  minimumRelativeDelta: nonNegativeFiniteNumber,
  minimumPersistenceDays: z.number().int().min(1).max(365),
  madZThreshold: nonNegativeFiniteNumber.optional(),
  requireFinalData: z.boolean(),
  requireCompleteCoverage: z.boolean(),
  blockOnUnresolvedProviderAnomaly: z.boolean(),
  maxContributionItems: z.number().int().min(1).max(20).optional(),
});

const evaluationInputSchema = z.strictObject({
  policy: policySchema,
  targetWindow: z.strictObject({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
  }),
  baselineWindow: z.strictObject({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
  }),
  observations: z.array(dailyObservationSchema).min(1).max(1_096),
  providerAnomalies: z.array(providerAnomalyIntervalSchema).max(64).optional(),
  contributions: z.array(contributionSliceSchema).max(500).optional(),
});

export type SearchAnomalyMetric = z.infer<typeof metricSchema>;
export type SearchAnomalyBaselineMode = z.infer<typeof baselineModeSchema>;
export type SearchStreamIdentity = z.infer<typeof streamIdentitySchema>;
export type SearchDailyObservation = z.infer<typeof dailyObservationSchema>;
export type ProviderAnomalyInterval = z.infer<typeof providerAnomalyIntervalSchema>;
export type SearchContributionSlice = z.infer<typeof contributionSliceSchema>;
export type SearchAnomalyPolicy = z.infer<typeof policySchema>;
export type SearchAnomalyInput = z.infer<typeof evaluationInputSchema>;

export type SearchAnomalyOutcome =
  | 'candidate'
  | 'no_candidate'
  | 'not_ready'
  | 'source_anomaly_possible';

export type SearchAnomalyFamily =
  | 'abrupt_drop_candidate'
  | 'abrupt_spike_candidate'
  | 'sustained_shift_candidate'
  | 'source_discontinuity_candidate';

export type SearchAnomalyReasonCode =
  | 'missing_baseline_observation'
  | 'missing_target_observation'
  | 'null_observation_value'
  | 'preliminary_observation'
  | 'unknown_finality_observation'
  | 'incomplete_coverage'
  | 'source_discontinuity'
  | 'below_minimum_baseline_volume'
  | 'within_normal_variance'
  | 'abrupt_drop_detected'
  | 'abrupt_spike_detected'
  | 'sustained_shift_detected'
  | 'robust_mad_threshold_exceeded'
  | 'overlapping_unresolved_provider_anomaly'
  | 'overlapping_resolved_provider_anomaly_restored'
  | 'day_of_week_reference_empty'
  | 'no_comparable_observations';

export interface ContributionItem {
  readonly dimension: SearchContributionSlice['dimension'];
  readonly key: string;
  readonly baselineValue: number | null;
  readonly targetValue: number | null;
  readonly delta: number | null;
  readonly absDelta: number | null;
  readonly coverage: SearchContributionSlice['coverage'];
  readonly arithmeticOnly: true;
  readonly causalClaim: false;
}

export interface ContributionSummary {
  readonly items: readonly ContributionItem[];
  readonly observedSliceDeltaTotal: number;
  readonly coverageComplete: boolean;
  readonly hiddenOrUnknownCount: number;
  readonly arithmeticOnly: true;
  readonly causalClaim: false;
}

export interface SearchAnomalyResult {
  readonly evaluationId: string;
  readonly outcome: SearchAnomalyOutcome;
  readonly family: SearchAnomalyFamily | null;
  readonly reasonCodes: readonly SearchAnomalyReasonCode[];
  readonly metric: SearchAnomalyMetric;
  readonly baselineMode: SearchAnomalyBaselineMode;
  readonly policy: Readonly<SearchAnomalyPolicy>;
  readonly targetWindow: Readonly<{ startDate: string; endDate: string; expectedDays: number; presentDays: number }>;
  readonly baselineWindow: Readonly<{ startDate: string; endDate: string; expectedDays: number; presentDays: number }>;
  readonly metrics: Readonly<{
    baselineCenter: number | null;
    targetCenter: number | null;
    absoluteDelta: number | null;
    relativeDelta: number | null;
    robustMad: number | null;
    robustZScore: number | null;
    exceedingTargetDays: number;
  }>;
  readonly overlappingProviderAnomalies: readonly Readonly<ProviderAnomalyInterval>[];
  readonly contributions: ContributionSummary | null;
  readonly strongInterpretationBlocked: boolean;
  readonly causalClaimAllowed: false;
  readonly actionAuthorityGranted: false;
  readonly incidentCreated: false;
  readonly recommendationCreated: false;
  readonly limitations: readonly string[];
}

function asciiCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeStream(stream: SearchStreamIdentity): string {
  return hashCanonicalJson({
    providerId: stream.providerId,
    propertyId: stream.propertyId,
    searchType: stream.searchType,
    schemaVersion: stream.schemaVersion,
    method: stream.method,
    dimensions: [...stream.dimensions].sort(asciiCompare),
    filters: [...stream.filters].sort(asciiCompare),
  });
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function roundTo6(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function windowsOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA <= endB && startB <= endA;
}

function buildContributions(
  slices: readonly SearchContributionSlice[] | undefined,
  maxItems: number,
): ContributionSummary | null {
  if (!slices || slices.length === 0) return null;

  const seen = new Set<string>();
  const items: ContributionItem[] = [];
  let observedSliceDeltaTotal = 0;
  let hiddenOrUnknownCount = 0;

  for (const slice of slices) {
    const key = `${slice.dimension}:${slice.key}`;
    if (seen.has(key)) {
      throw new SearchAnomalyError(
        'duplicate_contribution_key',
        `Duplicate contribution slice key: ${key}.`,
      );
    }
    seen.add(key);

    const hasBoth = slice.baselineValue !== null && slice.targetValue !== null;
    const delta = hasBoth ? roundTo6(slice.targetValue! - slice.baselineValue!) : null;
    const absDelta = delta === null ? null : roundTo6(Math.abs(delta));
    if (delta !== null) {
      observedSliceDeltaTotal += delta;
    }
    if (slice.coverage !== 'complete' || !hasBoth) {
      hiddenOrUnknownCount += 1;
    }

    items.push({
      dimension: slice.dimension,
      key: slice.key,
      baselineValue: slice.baselineValue,
      targetValue: slice.targetValue,
      delta,
      absDelta,
      coverage: slice.coverage,
      arithmeticOnly: true,
      causalClaim: false,
    });
  }

  items.sort((left, right) => {
    const leftAbs = left.absDelta ?? -1;
    const rightAbs = right.absDelta ?? -1;
    if (rightAbs !== leftAbs) return rightAbs - leftAbs;
    const dimDiff = asciiCompare(left.dimension, right.dimension);
    if (dimDiff !== 0) return dimDiff;
    return asciiCompare(left.key, right.key);
  });

  return {
    items: items.slice(0, maxItems),
    observedSliceDeltaTotal: roundTo6(observedSliceDeltaTotal),
    coverageComplete: hiddenOrUnknownCount === 0,
    hiddenOrUnknownCount,
    arithmeticOnly: true,
    causalClaim: false,
  };
}

/**
 * Evaluate bounded search-performance anomaly candidates over sanitized daily observations.
 */
export function evaluateSearchAnomaly(input: SearchAnomalyInput): SearchAnomalyResult {
  const parsed = evaluationInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new SearchAnomalyError('invalid_input', 'Search anomaly input or policy is invalid.');
  }

  const { policy, targetWindow, baselineWindow, observations } = parsed.data;
  if (targetWindow.startDate > targetWindow.endDate) {
    throw new SearchAnomalyError('invalid_input', 'targetWindow startDate cannot exceed endDate.');
  }
  if (baselineWindow.startDate > baselineWindow.endDate) {
    throw new SearchAnomalyError('invalid_input', 'baselineWindow startDate cannot exceed endDate.');
  }

  const expectedTargetDates = listIsoDatesInclusive(targetWindow.startDate, targetWindow.endDate);
  const expectedBaselineDates = listIsoDatesInclusive(baselineWindow.startDate, baselineWindow.endDate);
  if (expectedTargetDates.length > 366 || expectedBaselineDates.length > 732) {
    throw new SearchAnomalyError('invalid_input', 'Evaluation window exceeds maximum supported span.');
  }

  const byDate = new Map<string, SearchDailyObservation>();
  for (const obs of observations) {
    if (byDate.has(obs.date)) {
      throw new SearchAnomalyError(
        'duplicate_observation_date',
        `Duplicate observation date: ${obs.date}.`,
      );
    }
    byDate.set(obs.date, obs);
  }

  const seenAnomalies = new Set<string>();
  const providerAnomalies = [...(parsed.data.providerAnomalies ?? [])].sort((a, b) =>
    asciiCompare(a.anomalyId, b.anomalyId),
  );
  for (const anomaly of providerAnomalies) {
    if (anomaly.startDate > anomaly.endDate) {
      throw new SearchAnomalyError('invalid_input', `Provider anomaly ${anomaly.anomalyId} has startDate > endDate.`);
    }
    if (seenAnomalies.has(anomaly.anomalyId)) {
      throw new SearchAnomalyError(
        'duplicate_anomaly_context',
        `Duplicate provider anomaly ID: ${anomaly.anomalyId}.`,
      );
    }
    seenAnomalies.add(anomaly.anomalyId);
  }

  const targetObs: SearchDailyObservation[] = [];
  const baselineObs: SearchDailyObservation[] = [];
  const reasonSet = new Set<SearchAnomalyReasonCode>();

  let missingTarget = false;
  let missingBaseline = false;
  for (const date of expectedTargetDates) {
    const obs = byDate.get(date);
    if (!obs) {
      missingTarget = true;
    } else {
      targetObs.push(obs);
    }
  }
  for (const date of expectedBaselineDates) {
    const obs = byDate.get(date);
    if (!obs) {
      missingBaseline = true;
    } else {
      baselineObs.push(obs);
    }
  }

  if (missingTarget) reasonSet.add('missing_target_observation');
  if (missingBaseline) reasonSet.add('missing_baseline_observation');

  const allWindowObs = [...baselineObs, ...targetObs];
  const hasNullValue = allWindowObs.some((obs) => obs.value === null);
  if (hasNullValue) reasonSet.add('null_observation_value');

  const hasPreliminary = allWindowObs.some((obs) => obs.finality === 'preliminary');
  const hasUnknownFinality = allWindowObs.some((obs) => obs.finality === 'unknown');
  if (policy.requireFinalData) {
    if (hasPreliminary) reasonSet.add('preliminary_observation');
    if (hasUnknownFinality) reasonSet.add('unknown_finality_observation');
  }

  const hasIncompleteCoverage = allWindowObs.some((obs) => obs.coverage !== 'complete');
  if (policy.requireCompleteCoverage && hasIncompleteCoverage) {
    reasonSet.add('incomplete_coverage');
  }

  const streamDigests = new Set(allWindowObs.map((obs) => normalizeStream(obs.stream)));
  const hasDiscontinuity = streamDigests.size > 1;
  if (hasDiscontinuity) reasonSet.add('source_discontinuity');

  const overlappingAnomalies = providerAnomalies.filter(
    (item) =>
      item.affectedMetrics.includes(policy.metric)
      && (
        windowsOverlap(item.startDate, item.endDate, targetWindow.startDate, targetWindow.endDate)
        || windowsOverlap(item.startDate, item.endDate, baselineWindow.startDate, baselineWindow.endDate)
      ),
  );

  const hasUnresolvedAnomaly = overlappingAnomalies.some(
    (item) => item.status !== 'resolved' || !item.dataRestored,
  );
  const hasResolvedRestoredAnomaly = overlappingAnomalies.some(
    (item) => item.status === 'resolved' && item.dataRestored,
  );

  if (hasUnresolvedAnomaly) {
    reasonSet.add('overlapping_unresolved_provider_anomaly');
  } else if (hasResolvedRestoredAnomaly) {
    reasonSet.add('overlapping_resolved_provider_anomaly_restored');
  }

  const contributions = buildContributions(
    parsed.data.contributions,
    policy.maxContributionItems ?? 10,
  );

  const normalizedPolicy: Readonly<SearchAnomalyPolicy> = Object.freeze({
    id: policy.id,
    version: policy.version,
    metric: policy.metric,
    baselineMode: policy.baselineMode,
    minimumBaselineVolume: policy.minimumBaselineVolume,
    minimumAbsoluteDelta: policy.minimumAbsoluteDelta,
    minimumRelativeDelta: policy.minimumRelativeDelta,
    minimumPersistenceDays: policy.minimumPersistenceDays,
    ...(policy.madZThreshold === undefined ? {} : { madZThreshold: policy.madZThreshold }),
    requireFinalData: policy.requireFinalData,
    requireCompleteCoverage: policy.requireCompleteCoverage,
    blockOnUnresolvedProviderAnomaly: policy.blockOnUnresolvedProviderAnomaly,
    ...(policy.maxContributionItems === undefined ? {} : { maxContributionItems: policy.maxContributionItems }),
  });

  const finalize = (
    outcome: SearchAnomalyOutcome,
    family: SearchAnomalyFamily | null,
    metrics: SearchAnomalyResult['metrics'],
    strongInterpretationBlocked: boolean,
  ): SearchAnomalyResult => {
    const reasonCodes = [...reasonSet].sort(asciiCompare);
    const evaluationPayload = {
      outcome,
      family,
      reasonCodes,
      policy: normalizedPolicy,
      targetWindow,
      baselineWindow,
      metrics,
      overlappingProviderAnomalies: overlappingAnomalies,
      contributions,
      strongInterpretationBlocked,
    };
    return {
      evaluationId: 'search-anomaly:' + hashCanonicalJson(evaluationPayload),
      outcome,
      family,
      reasonCodes,
      metric: policy.metric,
      baselineMode: policy.baselineMode,
      policy: normalizedPolicy,
      targetWindow: {
        ...targetWindow,
        expectedDays: expectedTargetDates.length,
        presentDays: targetObs.length,
      },
      baselineWindow: {
        ...baselineWindow,
        expectedDays: expectedBaselineDates.length,
        presentDays: baselineObs.length,
      },
      metrics,
      overlappingProviderAnomalies: overlappingAnomalies,
      contributions,
      strongInterpretationBlocked,
      causalClaimAllowed: false,
      actionAuthorityGranted: false,
      incidentCreated: false,
      recommendationCreated: false,
      limitations: SEARCH_ANOMALY_LIMITATIONS,
    };
  };

  const emptyMetrics: SearchAnomalyResult['metrics'] = {
    baselineCenter: null,
    targetCenter: null,
    absoluteDelta: null,
    relativeDelta: null,
    robustMad: null,
    robustZScore: null,
    exceedingTargetDays: 0,
  };

  // Readiness gates: never emit anomaly candidate on missing/preliminary/incomplete/discontinuous data.
  if (
    missingTarget
    || missingBaseline
    || hasNullValue
    || (policy.requireFinalData && (hasPreliminary || hasUnknownFinality))
    || (policy.requireCompleteCoverage && hasIncompleteCoverage)
    || hasDiscontinuity
  ) {
    return finalize('not_ready', hasDiscontinuity ? 'source_discontinuity_candidate' : null, emptyMetrics, true);
  }

  // Filter baseline observations according to baselineMode.
  let baselineValues: number[];
  if (policy.baselineMode === 'day_of_week_matched') {
    const targetDaysOfWeek = new Set(targetObs.map((obs) => utcDayOfWeek(obs.date)));
    const matched = baselineObs.filter((obs) => targetDaysOfWeek.has(utcDayOfWeek(obs.date)));
    if (matched.length === 0) {
      reasonSet.add('day_of_week_reference_empty');
      return finalize('not_ready', null, emptyMetrics, true);
    }
    baselineValues = matched.map((obs) => obs.value!);
  } else {
    baselineValues = baselineObs.map((obs) => obs.value!);
  }

  const targetValues = targetObs.map((obs) => obs.value!);
  if (baselineValues.length === 0 || targetValues.length === 0) {
    reasonSet.add('no_comparable_observations');
    return finalize('not_ready', null, emptyMetrics, true);
  }

  const isRobust = policy.baselineMode === 'rolling_median_mad';
  const baselineCenter = isRobust ? median(baselineValues) : mean(baselineValues);
  const targetCenter = isRobust ? median(targetValues) : mean(targetValues);
  const absoluteDelta = targetCenter - baselineCenter;
  const relativeDelta = baselineCenter === 0 ? null : absoluteDelta / baselineCenter;

  let robustMad: number | null = null;
  let robustZScore: number | null = null;
  if (isRobust) {
    const deviations = baselineValues.map((v) => Math.abs(v - baselineCenter));
    robustMad = median(deviations);
    robustZScore = robustMad === 0 ? null : (0.6745 * absoluteDelta) / robustMad;
  }

  // Count how many target days individually breach both absolute and relative delta thresholds.
  let exceedingTargetDays = 0;
  for (const val of targetValues) {
    const dayAbs = val - baselineCenter;
    const dayRel = baselineCenter === 0 ? null : dayAbs / baselineCenter;
    const meetsAbs = Math.abs(dayAbs) >= policy.minimumAbsoluteDelta;
    const meetsRel = dayRel !== null && Math.abs(dayRel) >= policy.minimumRelativeDelta;
    if (meetsAbs && meetsRel) {
      exceedingTargetDays += 1;
    }
  }

  const computedMetrics: SearchAnomalyResult['metrics'] = {
    baselineCenter: roundTo6(baselineCenter),
    targetCenter: roundTo6(targetCenter),
    absoluteDelta: roundTo6(absoluteDelta),
    relativeDelta: relativeDelta === null ? null : roundTo6(relativeDelta),
    robustMad: robustMad === null ? null : roundTo6(robustMad),
    robustZScore: robustZScore === null ? null : roundTo6(robustZScore),
    exceedingTargetDays,
  };

  if (baselineCenter < policy.minimumBaselineVolume) {
    reasonSet.add('below_minimum_baseline_volume');
    return finalize('no_candidate', null, computedMetrics, false);
  }

  const meetsAbsDelta = Math.abs(absoluteDelta) >= policy.minimumAbsoluteDelta;
  const meetsRelDelta = relativeDelta !== null && Math.abs(relativeDelta) >= policy.minimumRelativeDelta;
  const meetsPersistence = exceedingTargetDays >= policy.minimumPersistenceDays;
  const meetsMadThreshold =
    policy.madZThreshold === undefined
    || !isRobust
    || (robustZScore !== null && Math.abs(robustZScore) >= policy.madZThreshold);

  if (isRobust && meetsMadThreshold && policy.madZThreshold !== undefined && meetsAbsDelta && meetsRelDelta) {
    reasonSet.add('robust_mad_threshold_exceeded');
  }

  const isUnusual = meetsAbsDelta && meetsRelDelta && meetsPersistence && meetsMadThreshold;

  if (!isUnusual) {
    reasonSet.add('within_normal_variance');
    return finalize('no_candidate', null, computedMetrics, false);
  }

  const family: SearchAnomalyFamily =
    exceedingTargetDays >= 3 && expectedTargetDates.length >= 3
      ? 'sustained_shift_candidate'
      : absoluteDelta < 0
        ? 'abrupt_drop_candidate'
        : 'abrupt_spike_candidate';

  reasonSet.add(
    family === 'sustained_shift_candidate'
      ? 'sustained_shift_detected'
      : absoluteDelta < 0
        ? 'abrupt_drop_detected'
        : 'abrupt_spike_detected',
  );

  // Overlapping unresolved provider anomaly suppresses strong site-performance claim.
  if (policy.blockOnUnresolvedProviderAnomaly && hasUnresolvedAnomaly) {
    return finalize('source_anomaly_possible', family, computedMetrics, true);
  }

  return finalize('candidate', family, computedMetrics, false);
}
