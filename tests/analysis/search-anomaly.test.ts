import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  SEARCH_ANOMALY_LIMITATIONS,
  SearchAnomalyError,
  evaluateSearchAnomaly,
  type SearchAnomalyPolicy,
  type SearchDailyObservation,
  type SearchStreamIdentity,
} from '../../src/analysis/search-anomaly.js';

const baseStream: SearchStreamIdentity = {
  providerId: 'gsc',
  propertyId: 'sc-domain-example-com',
  searchType: 'web',
  schemaVersion: '1.0.0',
  method: 'daily-search-analytics',
  dimensions: ['date'],
  filters: [],
};

const basePolicy: SearchAnomalyPolicy = {
  id: 'ldw-gsc-clicks-default',
  version: '1.0.0',
  metric: 'clicks',
  baselineMode: 'adjacent_comparable',
  minimumBaselineVolume: 100,
  minimumAbsoluteDelta: 40,
  minimumRelativeDelta: 0.25,
  minimumPersistenceDays: 1,
  requireFinalData: true,
  requireCompleteCoverage: true,
  blockOnUnresolvedProviderAnomaly: true,
  maxContributionItems: 5,
};

function obs(
  date: string,
  value: number | null,
  overrides: Partial<SearchDailyObservation> = {},
): SearchDailyObservation {
  return {
    date,
    value,
    finality: 'final',
    coverage: 'complete',
    stream: baseStream,
    ...overrides,
  };
}

test('#103 proof points 1-2: ordinary fluctuation yields no_candidate and abrupt drop yields candidate', () => {
  const normal = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-03' },
    targetWindow: { startDate: '2026-10-04', endDate: '2026-10-04' },
    observations: [
      obs('2026-10-01', 120),
      obs('2026-10-02', 118),
      obs('2026-10-03', 122),
      obs('2026-10-04', 110),
    ],
  });
  assert.equal(normal.outcome, 'no_candidate');
  assert.equal(normal.family, null);
  assert.ok(normal.reasonCodes.includes('within_normal_variance'));
  assert.equal(normal.limitations, SEARCH_ANOMALY_LIMITATIONS);

  const drop = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-03' },
    targetWindow: { startDate: '2026-10-04', endDate: '2026-10-04' },
    observations: [
      obs('2026-10-01', 200),
      obs('2026-10-02', 200),
      obs('2026-10-03', 200),
      obs('2026-10-04', 100),
    ],
  });
  assert.equal(drop.outcome, 'candidate');
  assert.equal(drop.family, 'abrupt_drop_candidate');
  assert.equal(drop.metrics.absoluteDelta, -100);
  assert.equal(drop.metrics.relativeDelta, -0.5);
  assert.equal(drop.causalClaimAllowed, false);
  assert.equal(drop.actionAuthorityGranted, false);
  assert.equal(drop.incidentCreated, false);
  assert.equal(drop.recommendationCreated, false);
});

test('#103 proof points 3-6: low volume, missing day, preliminary period, and stream discontinuity fail closed', () => {
  // 3. Tiny baseline below minimum volume (-50% drop, but baseline=10 < 100)
  const lowVolume = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [obs('2026-10-01', 10), obs('2026-10-02', 10), obs('2026-10-03', 5)],
  });
  assert.equal(lowVolume.outcome, 'no_candidate');
  assert.ok(lowVolume.reasonCodes.includes('below_minimum_baseline_volume'));

  // 4. Missing day -> not_ready, never zero
  const missingDay = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-03' },
    targetWindow: { startDate: '2026-10-04', endDate: '2026-10-04' },
    observations: [obs('2026-10-01', 200), obs('2026-10-03', 200), obs('2026-10-04', 100)],
  });
  assert.equal(missingDay.outcome, 'not_ready');
  assert.ok(missingDay.reasonCodes.includes('missing_baseline_observation'));
  assert.equal(missingDay.metrics.baselineCenter, null);

  // 5. Preliminary newest period -> not_ready
  const preliminary = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [
      obs('2026-10-01', 200),
      obs('2026-10-02', 200),
      obs('2026-10-03', 100, { finality: 'preliminary' }),
    ],
  });
  assert.equal(preliminary.outcome, 'not_ready');
  assert.ok(preliminary.reasonCodes.includes('preliminary_observation'));

  // 6. Stream/filter/search-type discontinuity -> not_ready
  const discontinuity = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [
      obs('2026-10-01', 200),
      obs('2026-10-02', 200),
      obs('2026-10-03', 100, { stream: { ...baseStream, searchType: 'discover' } }),
    ],
  });
  assert.equal(discontinuity.outcome, 'not_ready');
  assert.equal(discontinuity.family, 'source_discontinuity_candidate');
  assert.ok(discontinuity.reasonCodes.includes('source_discontinuity'));
});

test('#103 proof points 7-8: overlapping provider anomaly yields source_anomaly_possible and restored evidence re-evaluates cleanly', () => {
  const inputBase = {
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [obs('2026-10-01', 200), obs('2026-10-02', 200), obs('2026-10-03', 80)],
  };

  const activeAnomaly = evaluateSearchAnomaly({
    ...inputBase,
    providerAnomalies: [
      {
        anomalyId: 'gsc-2026-10-03-logging',
        providerId: 'gsc',
        report: 'performance',
        affectedMetrics: ['clicks', 'impressions'],
        startDate: '2026-10-03',
        endDate: '2026-10-03',
        status: 'investigating',
        dataRestored: false,
        provenanceRef: 'https://support.google.com/webmasters/answer/6211453',
        appliesConfidence: 'high',
        observedAt: '2026-10-04T12:00:00.000Z',
      },
    ],
  });
  assert.equal(activeAnomaly.outcome, 'source_anomaly_possible');
  assert.equal(activeAnomaly.strongInterpretationBlocked, true);
  assert.ok(activeAnomaly.reasonCodes.includes('overlapping_unresolved_provider_anomaly'));

  const restored = evaluateSearchAnomaly({
    ...inputBase,
    providerAnomalies: [
      {
        anomalyId: 'gsc-2026-10-03-logging',
        providerId: 'gsc',
        report: 'performance',
        affectedMetrics: ['clicks', 'impressions'],
        startDate: '2026-10-03',
        endDate: '2026-10-03',
        status: 'resolved',
        dataRestored: true,
        provenanceRef: 'https://support.google.com/webmasters/answer/6211453',
        appliesConfidence: 'high',
        observedAt: '2026-10-08T12:00:00.000Z',
      },
    ],
  });
  assert.equal(restored.outcome, 'candidate');
  assert.equal(restored.strongInterpretationBlocked, false);
  assert.ok(restored.reasonCodes.includes('overlapping_resolved_provider_anomaly_restored'));
  assert.notEqual(restored.evaluationId, activeAnomaly.evaluationId);
});

test('#103 proof points 9-12: day-of-week reference, arithmetic contribution decomposition, and deterministic ordering', () => {
  // 9. Day-of-week reference differs from naive adjacent-period result
  // 2026-10-05 is Monday (low baseline of 100 on 2026-09-28 Monday); Tue-Sun were 250.
  const observations = [
    obs('2026-09-28', 100), // Mon
    obs('2026-09-29', 250), // Tue
    obs('2026-09-30', 250), // Wed
    obs('2026-10-01', 250), // Thu
    obs('2026-10-02', 250), // Fri
    obs('2026-10-03', 250), // Sat
    obs('2026-10-04', 250), // Sun
    obs('2026-10-05', 105), // Mon
  ];

  const adjacent = evaluateSearchAnomaly({
    policy: { ...basePolicy, baselineMode: 'adjacent_comparable' },
    baselineWindow: { startDate: '2026-09-28', endDate: '2026-10-04' },
    targetWindow: { startDate: '2026-10-05', endDate: '2026-10-05' },
    observations,
  });
  const dow = evaluateSearchAnomaly({
    policy: { ...basePolicy, baselineMode: 'day_of_week_matched' },
    baselineWindow: { startDate: '2026-09-28', endDate: '2026-10-04' },
    targetWindow: { startDate: '2026-10-05', endDate: '2026-10-05' },
    observations,
  });
  assert.equal(adjacent.outcome, 'candidate');
  assert.equal(dow.outcome, 'no_candidate');

  // 10. Arithmetic contribution decomposition preserves hidden/unknown coverage
  const contribA = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [obs('2026-10-01', 200), obs('2026-10-02', 200), obs('2026-10-03', 100)],
    contributions: [
      { dimension: 'page', key: '/a', baselineValue: 100, targetValue: 60, coverage: 'complete' },
      { dimension: 'query', key: 'anonymized', baselineValue: 50, targetValue: null, coverage: 'anonymized' },
    ],
  });
  const contribB = evaluateSearchAnomaly({
    policy: basePolicy,
    baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-02' },
    targetWindow: { startDate: '2026-10-03', endDate: '2026-10-03' },
    observations: [obs('2026-10-03', 100), obs('2026-10-02', 200), obs('2026-10-01', 200)],
    contributions: [
      { dimension: 'query', key: 'anonymized', baselineValue: 50, targetValue: null, coverage: 'anonymized' },
      { dimension: 'page', key: '/a', baselineValue: 100, targetValue: 60, coverage: 'complete' },
    ],
  });
  assert.deepEqual(contribA, contribB);
  assert.equal(contribA.contributions!.coverageComplete, false);
  assert.equal(contribA.contributions!.hiddenOrUnknownCount, 1);
  assert.equal(contribA.contributions!.observedSliceDeltaTotal, -40);
  assert.equal(contribA.contributions!.arithmeticOnly, true);
  assert.equal(contribA.contributions!.causalClaim, false);
});

test('invalid inputs, duplicate dates, and ill-formed UTF-16 fail closed with SearchAnomalyError', () => {
  assert.throws(
    () => evaluateSearchAnomaly({
      policy: basePolicy,
      baselineWindow: { startDate: '2026-10-05', endDate: '2026-10-01' },
      targetWindow: { startDate: '2026-10-06', endDate: '2026-10-06' },
      observations: [obs('2026-10-06', 100)],
    }),
    (error: unknown) => error instanceof SearchAnomalyError && error.code === 'invalid_input',
  );
  assert.throws(
    () => evaluateSearchAnomaly({
      policy: basePolicy,
      baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-01' },
      targetWindow: { startDate: '2026-10-02', endDate: '2026-10-02' },
      observations: [obs('2026-10-01', 100), obs('2026-10-01', 120)],
    }),
    (error: unknown) => error instanceof SearchAnomalyError && error.code === 'duplicate_observation_date',
  );
  assert.throws(
    () => evaluateSearchAnomaly({
      policy: basePolicy,
      baselineWindow: { startDate: '2026-10-01', endDate: '2026-10-01' },
      targetWindow: { startDate: '2026-10-02', endDate: '2026-10-02' },
      observations: [obs('2026-10-01', 100, { stream: { ...baseStream, filters: ['bad-\ud800'] } })],
    }),
    (error: unknown) => error instanceof SearchAnomalyError && error.code === 'invalid_input',
  );
});

test('search anomaly production module has no network, persistence, runtime AI, or mutation coupling', () => {
  const source = readFileSync('src/analysis/search-anomaly.ts', 'utf8');
  assert.doesNotMatch(source, /from ['"]node:(?:http|https|net|tls|dns|dgram|child_process|worker_threads|fs|sqlite)['"]/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /persistCollection|createRecommendation|updateRecommendation/);
});
