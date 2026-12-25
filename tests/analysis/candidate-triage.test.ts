import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CANDIDATE_TRIAGE_LIMITATIONS,
  CandidateTriageError,
  evaluateCandidateTriage,
  type CandidateTriagePolicy,
  type TriageCandidateInput,
} from '../../src/analysis/candidate-triage.js';

const basePolicy: CandidateTriagePolicy = {
  id: 'ldw-triage-default',
  version: '1.0.0',
  requireMeasurementReadinessForClasses: ['search', 'ai_visibility', 'local'],
  allowMediumEffortReviewNow: false,
};

function candidate(overrides: Partial<TriageCandidateInput> = {}): TriageCandidateInput {
  return {
    candidateId: 'cand-default',
    candidateRevision: 1,
    candidateClass: 'search',
    evidenceRefs: ['obs-001'],
    evidenceReadiness: 'ready',
    workStatus: 'new',
    authorityGate: 'clear',
    businessRelevance: 'high',
    effort: 'low',
    risk: 'reversible',
    remeasurementReadiness: 'ready',
    ...overrides,
  };
}

test('#102 proof points 1-7: transparent bucket routing across heterogeneous candidate classes without a universal score', () => {
  const result = evaluateCandidateTriage({
    policy: basePolicy,
    candidates: [
      // 1. High materiality / high business relevance, but partial evidence -> unknown (never top priority)
      candidate({
        candidateId: 'cand-incomplete',
        evidenceReadiness: 'partial',
        providerAdvisory: {
          providerId: 'bing-webmaster',
          advisoryStatus: 'provider_recommendation_observed',
          providerSeverity: 'High',
          providerScore: 98,
          observedAt: '2026-10-22T06:00:00.000Z',
        },
      }),
      // 2. High business relevance + ready + low risk + low effort -> review_now
      candidate({
        candidateId: 'cand-ready-search',
        candidateClass: 'search',
      }),
      // 3. High value but consequential / owner-gated -> blocked (never auto-action)
      candidate({
        candidateId: 'cand-owner-gated',
        authorityGate: 'owner_approval_required',
        risk: 'consequential',
      }),
      // 4. Duplicate and in-progress items -> no_action / monitor
      candidate({
        candidateId: 'cand-duplicate',
        workStatus: 'duplicate',
      }),
      candidate({
        candidateId: 'cand-in-progress',
        workStatus: 'in_progress',
      }),
      // 5. Low business relevance technical opportunity -> monitor despite ready evidence and high provider score
      candidate({
        candidateId: 'cand-low-biz',
        candidateClass: 'technical',
        businessRelevance: 'low',
        providerAdvisory: {
          providerId: 'gsc',
          advisoryStatus: 'provider_recommendation_observed',
          providerScore: 95,
          observedAt: '2026-10-22T06:00:00.000Z',
        },
      }),
      // 6. Security class uses class-appropriate policy (exempt from SEO measurement readiness) -> review_now
      candidate({
        candidateId: 'cand-security-ready',
        candidateClass: 'security',
        remeasurementReadiness: 'unknown',
      }),
      // 7. Missing business relevance -> unknown (never coerced to numeric zero)
      candidate({
        candidateId: 'cand-missing-biz',
        businessRelevance: 'unknown',
      }),
    ],
  });

  assert.match(result.triageId, /^candidate-triage:[a-f0-9]{64}$/);
  assert.equal(result.limitations, CANDIDATE_TRIAGE_LIMITATIONS);

  const byId = new Map(result.items.map((item) => [item.candidateId, item]));
  assert.equal(byId.get('cand-incomplete')!.bucket, 'unknown');
  assert.ok(byId.get('cand-incomplete')!.unresolvedDimensions.includes('evidenceReadiness'));
  assert.equal(byId.get('cand-incomplete')!.providerAdvisory?.advisoryOnly, true);

  assert.equal(byId.get('cand-ready-search')!.bucket, 'review_now');
  assert.ok(byId.get('cand-ready-search')!.reasonCodes.includes('meets_review_now_policy'));

  assert.equal(byId.get('cand-owner-gated')!.bucket, 'blocked');
  assert.ok(byId.get('cand-owner-gated')!.reasonCodes.includes('owner_approval_gate'));
  assert.ok(byId.get('cand-owner-gated')!.reasonCodes.includes('consequential_risk_requires_decision'));

  assert.equal(byId.get('cand-duplicate')!.bucket, 'no_action');
  assert.equal(byId.get('cand-in-progress')!.bucket, 'monitor');

  assert.equal(byId.get('cand-low-biz')!.bucket, 'monitor');
  assert.ok(byId.get('cand-low-biz')!.reasonCodes.includes('business_relevance_low'));
  assert.ok(byId.get('cand-low-biz')!.reasonCodes.includes('provider_advisory_context_only'));

  assert.equal(byId.get('cand-security-ready')!.bucket, 'review_now');
  assert.ok(byId.get('cand-security-ready')!.reasonCodes.includes('class_policy_exempt_from_seo_measurement'));

  assert.equal(byId.get('cand-missing-biz')!.bucket, 'unknown');
  assert.ok(byId.get('cand-missing-biz')!.unresolvedDimensions.includes('businessRelevance'));

  // Proof point 9 & 10: raw component dimensions preserved, no authority granted, no canonical priority mutation.
  for (const item of result.items) {
    assert.equal(item.humanDecisionRequired, true);
    assert.equal(item.actionAuthorityGranted, false);
    assert.equal(item.canonicalPriorityMutated, false);
    assert.ok(item.dimensions.evidenceReadiness);
  }

  // Deterministic ordering: review_now candidates come first, sorted by candidateId.
  assert.deepEqual(
    result.items.slice(0, 2).map((item) => item.candidateId),
    ['cand-ready-search', 'cand-security-ready'],
  );
});

test('#102 proof point 8 & multi-blocker precedence: changing policy changes triageId and combined blockers retain every reason', () => {
  const mediumEffort = candidate({
    candidateId: 'cand-medium-effort',
    effort: 'medium',
  });
  const combinedBlockers = candidate({
    candidateId: 'cand-multi-blocker',
    workStatus: 'in_progress',
    authorityGate: 'owner_approval_required',
    evidenceReadiness: 'partial',
    businessRelevance: 'unknown',
    risk: 'consequential',
    remeasurementReadiness: 'unknown',
  });

  const strictRun = evaluateCandidateTriage({
    policy: basePolicy,
    candidates: [combinedBlockers, mediumEffort],
  });
  const relaxedRun = evaluateCandidateTriage({
    policy: {
      ...basePolicy,
      version: '1.1.0',
      allowMediumEffortReviewNow: true,
    },
    candidates: [mediumEffort, combinedBlockers],
  });

  assert.notEqual(strictRun.triageId, relaxedRun.triageId);
  assert.equal(
    strictRun.items.find((item) => item.candidateId === 'cand-medium-effort')!.bucket,
    'plan_next',
  );
  assert.equal(
    relaxedRun.items.find((item) => item.candidateId === 'cand-medium-effort')!.bucket,
    'review_now',
  );

  // Combined multi-blocker keeps primary bucket 'monitor' (in_progress) while retaining all 6 underlying reason codes.
  const multi = strictRun.items.find((item) => item.candidateId === 'cand-multi-blocker')!;
  assert.equal(multi.bucket, 'monitor');
  for (const reason of [
    'work_already_in_progress',
    'owner_approval_gate',
    'evidence_partial',
    'business_relevance_unknown',
    'consequential_risk_requires_decision',
    'remeasurement_unknown',
  ] as const) {
    assert.ok(multi.reasonCodes.includes(reason), `missing expected reason ${reason}`);
  }
});

test('provider advisory severity and score never override triage bucket and input order does not change triageId', () => {
  const a = candidate({
    candidateId: 'cand-a',
    businessRelevance: 'low',
    providerAdvisory: {
      providerId: 'bing-webmaster',
      advisoryStatus: 'provider_recommendation_observed',
      providerSeverity: 'High',
      providerScore: 100,
      observedAt: '2026-10-22T06:00:00.000Z',
    },
  });
  const b = candidate({
    candidateId: 'cand-b',
    businessRelevance: 'low',
    providerAdvisory: {
      providerId: 'bing-webmaster',
      advisoryStatus: 'provider_recommendation_no_longer_observed',
      providerSeverity: 'Low',
      providerScore: 0,
      observedAt: '2026-10-22T06:00:00.000Z',
    },
  });

  const first = evaluateCandidateTriage({ policy: basePolicy, candidates: [a, b] });
  const reversed = evaluateCandidateTriage({ policy: basePolicy, candidates: [b, a] });
  assert.deepEqual(reversed, first);
  assert.equal(first.items[0]!.bucket, 'monitor');
  assert.equal(first.items[1]!.bucket, 'monitor');
});

test('invalid inputs, extra fields, ill-formed UTF-16, and duplicate identities fail closed with CandidateTriageError', () => {
  assert.throws(
    () => evaluateCandidateTriage({ policy: basePolicy, candidates: [] }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'invalid_input',
  );
  assert.throws(
    () => evaluateCandidateTriage({
      policy: basePolicy,
      candidates: [candidate({ candidateId: 'dup' }), candidate({ candidateId: 'dup' })],
    }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'duplicate_candidate',
  );
  assert.throws(
    () => evaluateCandidateTriage({
      policy: basePolicy,
      candidates: [candidate({ evidenceRefs: ['obs-1', 'obs-1'] })],
    }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'duplicate_evidence_ref',
  );
  assert.throws(
    () => evaluateCandidateTriage({
      policy: { ...basePolicy, requireMeasurementReadinessForClasses: ['search', 'search'] },
      candidates: [candidate()],
    }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'duplicate_policy_class',
  );
  assert.throws(
    () => evaluateCandidateTriage({
      policy: basePolicy,
      candidates: [{ ...candidate(), universalScore: 99 } as any],
    }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'invalid_input',
  );
  assert.throws(
    () => evaluateCandidateTriage({
      policy: basePolicy,
      candidates: [candidate({
        providerAdvisory: {
          providerId: 'bing-webmaster',
          advisoryStatus: 'provider_recommendation_observed',
          providerSeverity: 'High-\ud800',
          observedAt: '2026-10-22T06:00:00.000Z',
        },
      })],
    }),
    (error: unknown) => error instanceof CandidateTriageError && error.code === 'invalid_input',
  );
});

test('candidate triage production module has no network, persistence, runtime AI, or recommendation mutation coupling', () => {
  const source = readFileSync('src/analysis/candidate-triage.ts', 'utf8');
  assert.doesNotMatch(source, /from ['"]node:(?:http|https|net|tls|dns|dgram|child_process|worker_threads|fs|sqlite)['"]/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /persistCollection|createRecommendation|updateRecommendation/);
});
