import { z } from 'zod';
import { identifier, shortText, timestamp, version } from '../contracts/primitives.js';
import { hashCanonicalJson } from '../lib/canonical-json.js';

/**
 * Application-local transparent candidate triage profile (OPPORTUNITY-TRIAGE-001 / #102).
 *
 * This module provides deterministic, rule-based decision support without a universal
 * SEO/AI score. It never grants approval/implementation/mutation authority and never
 * overwrites canonical recommendation priority.
 */
export const CANDIDATE_TRIAGE_LIMITATIONS = Object.freeze([
  'Application-local decision support only: not a universal SEO score, AI visibility score, or ROI forecast.',
  'Triage grants no recommendation acceptance, implementation, publishing, or provider/account mutation authority.',
  'Canonical recommendation priority remains human/trusted-caller authored and is never modified by triage.',
  'Provider advisory labels and scores are preserved as sourced context only and never determine G.A.S./LDW priority.',
  'Missing, partial, or unknown dimensions remain explicit unknown states and are never coerced to numeric zero.',
] as const);

export type CandidateTriageErrorCode =
  | 'invalid_input'
  | 'duplicate_candidate'
  | 'duplicate_evidence_ref'
  | 'duplicate_policy_class';

export class CandidateTriageError extends Error {
  override name = 'CandidateTriageError';

  constructor(
    readonly code: CandidateTriageErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const wellFormedShortText = shortText.refine(
  (value) => value.isWellFormed(),
  'Text must contain well-formed UTF-16.',
);

const candidateClassSchema = z.enum([
  'search',
  'ai_visibility',
  'local',
  'technical',
  'security',
  'availability',
]);
const evidenceReadinessSchema = z.enum(['ready', 'partial', 'not_ready', 'unknown']);
const workStatusSchema = z.enum(['new', 'duplicate', 'in_progress', 'superseded']);
const authorityGateSchema = z.enum([
  'clear',
  'owner_approval_required',
  'customer_approval_required',
  'provider_gate_blocked',
  'unknown',
]);
const businessRelevanceSchema = z.enum(['high', 'medium', 'low', 'unknown']);
const effortSchema = z.enum(['low', 'medium', 'high', 'unknown']);
const riskSchema = z.enum(['reversible', 'moderate', 'consequential', 'unknown']);
const remeasurementReadinessSchema = z.enum(['ready', 'not_ready', 'unknown']);
const providerAdvisoryStatusSchema = z.enum([
  'provider_recommendation_observed',
  'provider_recommendation_changed',
  'provider_recommendation_no_longer_observed',
  'provider_recommendation_status_unknown',
]);

const providerAdvisorySchema = z.strictObject({
  providerId: identifier,
  advisoryStatus: providerAdvisoryStatusSchema,
  providerSeverity: wellFormedShortText.optional(),
  providerScore: z
    .number()
    .finite()
    .min(0)
    .max(100)
    .refine((value) => !Object.is(value, -0), 'Provider score cannot be negative zero.')
    .optional(),
  observedAt: timestamp,
});

const candidateSchema = z.strictObject({
  candidateId: identifier,
  candidateRevision: z.number().int().min(1).max(1_000_000),
  candidateClass: candidateClassSchema,
  evidenceRefs: z.array(identifier).min(1).max(32),
  evidenceReadiness: evidenceReadinessSchema,
  workStatus: workStatusSchema,
  authorityGate: authorityGateSchema,
  businessRelevance: businessRelevanceSchema,
  effort: effortSchema,
  risk: riskSchema,
  remeasurementReadiness: remeasurementReadinessSchema,
  providerAdvisory: providerAdvisorySchema.optional(),
});

const policySchema = z.strictObject({
  id: identifier,
  version,
  requireMeasurementReadinessForClasses: z.array(candidateClassSchema).max(6),
  allowMediumEffortReviewNow: z.boolean(),
});

const evaluationInputSchema = z.strictObject({
  policy: policySchema,
  candidates: z.array(candidateSchema).min(1).max(200),
});

export type TriageCandidateClass = z.infer<typeof candidateClassSchema>;
export type TriageCandidateInput = z.infer<typeof candidateSchema>;
export type CandidateTriagePolicy = z.infer<typeof policySchema>;
export type CandidateTriageInput = z.infer<typeof evaluationInputSchema>;

export type TriageBucket =
  | 'review_now'
  | 'plan_next'
  | 'blocked'
  | 'monitor'
  | 'unknown'
  | 'no_action';

export type TriageReasonCode =
  | 'duplicate_work'
  | 'work_already_in_progress'
  | 'work_superseded'
  | 'owner_approval_gate'
  | 'customer_approval_gate'
  | 'provider_gate_blocked'
  | 'authority_gate_unknown'
  | 'consequential_risk_requires_decision'
  | 'evidence_partial'
  | 'evidence_not_ready'
  | 'evidence_unknown'
  | 'business_relevance_unknown'
  | 'business_relevance_low'
  | 'business_relevance_medium'
  | 'risk_unknown'
  | 'effort_unknown'
  | 'high_effort_requires_planning'
  | 'medium_effort_requires_planning'
  | 'remeasurement_not_ready'
  | 'remeasurement_unknown'
  | 'class_policy_exempt_from_seo_measurement'
  | 'provider_advisory_context_only'
  | 'meets_review_now_policy';

export interface TriageCandidateResult {
  readonly candidateId: string;
  readonly candidateRevision: number;
  readonly candidateClass: TriageCandidateClass;
  readonly evidenceRefs: readonly string[];
  readonly bucket: TriageBucket;
  readonly reasonCodes: readonly TriageReasonCode[];
  readonly unresolvedDimensions: readonly string[];
  readonly dimensions: Readonly<{
    evidenceReadiness: TriageCandidateInput['evidenceReadiness'];
    workStatus: TriageCandidateInput['workStatus'];
    authorityGate: TriageCandidateInput['authorityGate'];
    businessRelevance: TriageCandidateInput['businessRelevance'];
    effort: TriageCandidateInput['effort'];
    risk: TriageCandidateInput['risk'];
    remeasurementReadiness: TriageCandidateInput['remeasurementReadiness'];
  }>;
  readonly providerAdvisory?: Readonly<
    NonNullable<TriageCandidateInput['providerAdvisory']> & { readonly advisoryOnly: true }
  >;
  readonly humanDecisionRequired: true;
  readonly actionAuthorityGranted: false;
  readonly canonicalPriorityMutated: false;
}

export interface CandidateTriageProfile {
  readonly triageId: string;
  readonly policy: Readonly<{
    id: string;
    version: string;
    requireMeasurementReadinessForClasses: readonly TriageCandidateClass[];
    allowMediumEffortReviewNow: boolean;
  }>;
  readonly items: readonly TriageCandidateResult[];
  readonly limitations: readonly string[];
}

const BUCKET_ORDER: Readonly<Record<TriageBucket, number>> = Object.freeze({
  review_now: 0,
  plan_next: 1,
  blocked: 2,
  monitor: 3,
  unknown: 4,
  no_action: 5,
});

function asciiCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function classifyCandidate(
  candidate: TriageCandidateInput,
  policy: CandidateTriagePolicy,
  measurementRequiredSet: ReadonlySet<TriageCandidateClass>,
): TriageCandidateResult {
  const reasons = new Set<TriageReasonCode>();
  const unresolved: string[] = [];

  if (candidate.workStatus === 'duplicate') reasons.add('duplicate_work');
  if (candidate.workStatus === 'in_progress') reasons.add('work_already_in_progress');
  if (candidate.workStatus === 'superseded') reasons.add('work_superseded');

  if (candidate.authorityGate === 'owner_approval_required') reasons.add('owner_approval_gate');
  if (candidate.authorityGate === 'customer_approval_required') reasons.add('customer_approval_gate');
  if (candidate.authorityGate === 'provider_gate_blocked') reasons.add('provider_gate_blocked');
  if (candidate.authorityGate === 'unknown') {
    reasons.add('authority_gate_unknown');
    unresolved.push('authorityGate');
  }

  if (candidate.evidenceReadiness === 'partial') {
    reasons.add('evidence_partial');
    unresolved.push('evidenceReadiness');
  } else if (candidate.evidenceReadiness === 'not_ready') {
    reasons.add('evidence_not_ready');
    unresolved.push('evidenceReadiness');
  } else if (candidate.evidenceReadiness === 'unknown') {
    reasons.add('evidence_unknown');
    unresolved.push('evidenceReadiness');
  }

  if (candidate.businessRelevance === 'unknown') {
    reasons.add('business_relevance_unknown');
    unresolved.push('businessRelevance');
  } else if (candidate.businessRelevance === 'low') {
    reasons.add('business_relevance_low');
  } else if (candidate.businessRelevance === 'medium') {
    reasons.add('business_relevance_medium');
  }

  if (candidate.risk === 'consequential') {
    reasons.add('consequential_risk_requires_decision');
  } else if (candidate.risk === 'unknown') {
    reasons.add('risk_unknown');
    unresolved.push('risk');
  }

  if (candidate.effort === 'unknown') {
    reasons.add('effort_unknown');
    unresolved.push('effort');
  } else if (candidate.effort === 'high') {
    reasons.add('high_effort_requires_planning');
  } else if (candidate.effort === 'medium' && !policy.allowMediumEffortReviewNow) {
    reasons.add('medium_effort_requires_planning');
  }

  const requiresMeasurement = measurementRequiredSet.has(candidate.candidateClass);
  if (requiresMeasurement) {
    if (candidate.remeasurementReadiness === 'not_ready') {
      reasons.add('remeasurement_not_ready');
      unresolved.push('remeasurementReadiness');
    } else if (candidate.remeasurementReadiness === 'unknown') {
      reasons.add('remeasurement_unknown');
      unresolved.push('remeasurementReadiness');
    }
  } else {
    reasons.add('class_policy_exempt_from_seo_measurement');
  }

  if (candidate.providerAdvisory !== undefined) {
    reasons.add('provider_advisory_context_only');
  }

  let bucket: TriageBucket;
  if (candidate.workStatus === 'duplicate' || candidate.workStatus === 'superseded') {
    bucket = 'no_action';
  } else if (candidate.workStatus === 'in_progress') {
    bucket = 'monitor';
  } else if (
    candidate.authorityGate === 'owner_approval_required'
    || candidate.authorityGate === 'customer_approval_required'
    || candidate.authorityGate === 'provider_gate_blocked'
    || candidate.risk === 'consequential'
  ) {
    bucket = 'blocked';
  } else if (
    candidate.evidenceReadiness !== 'ready'
    || candidate.authorityGate === 'unknown'
    || candidate.businessRelevance === 'unknown'
    || candidate.risk === 'unknown'
    || candidate.effort === 'unknown'
  ) {
    bucket = 'unknown';
  } else if (candidate.businessRelevance === 'low') {
    bucket = 'monitor';
  } else if (
    (requiresMeasurement && candidate.remeasurementReadiness !== 'ready')
    || candidate.effort === 'high'
    || (candidate.effort === 'medium' && !policy.allowMediumEffortReviewNow)
    || candidate.businessRelevance === 'medium'
  ) {
    bucket = 'plan_next';
  } else {
    reasons.add('meets_review_now_policy');
    bucket = 'review_now';
  }

  const sortedReasons = [...reasons].sort(asciiCompare);
  const sortedUnresolved = [...unresolved].sort(asciiCompare);
  const sortedEvidenceRefs = [...candidate.evidenceRefs].sort(asciiCompare);

  return {
    candidateId: candidate.candidateId,
    candidateRevision: candidate.candidateRevision,
    candidateClass: candidate.candidateClass,
    evidenceRefs: sortedEvidenceRefs,
    bucket,
    reasonCodes: sortedReasons,
    unresolvedDimensions: sortedUnresolved,
    dimensions: {
      evidenceReadiness: candidate.evidenceReadiness,
      workStatus: candidate.workStatus,
      authorityGate: candidate.authorityGate,
      businessRelevance: candidate.businessRelevance,
      effort: candidate.effort,
      risk: candidate.risk,
      remeasurementReadiness: candidate.remeasurementReadiness,
    },
    ...(candidate.providerAdvisory === undefined
      ? {}
      : { providerAdvisory: { ...candidate.providerAdvisory, advisoryOnly: true as const } }),
    humanDecisionRequired: true,
    actionAuthorityGranted: false,
    canonicalPriorityMutated: false,
  };
}

/**
 * Evaluate evidence-backed candidates under an explicit, versioned triage policy.
 * Deterministic and pure: no network, persistence, runtime AI, or authority mutation.
 */
export function evaluateCandidateTriage(input: CandidateTriageInput): CandidateTriageProfile {
  const parsed = evaluationInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new CandidateTriageError('invalid_input', 'Candidate triage input or policy is invalid.');
  }
  const { policy, candidates } = parsed.data;

  const measurementRequiredSet = new Set<TriageCandidateClass>();
  for (const candidateClass of policy.requireMeasurementReadinessForClasses) {
    if (measurementRequiredSet.has(candidateClass)) {
      throw new CandidateTriageError(
        'duplicate_policy_class',
        `Duplicate candidate class in triage policy: ${candidateClass}.`,
      );
    }
    measurementRequiredSet.add(candidateClass);
  }

  const seenCandidates = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.candidateId}@${candidate.candidateRevision}`;
    if (seenCandidates.has(key)) {
      throw new CandidateTriageError(
        'duplicate_candidate',
        `Duplicate candidate identity in triage input: ${key}.`,
      );
    }
    seenCandidates.add(key);

    const seenRefs = new Set<string>();
    for (const ref of candidate.evidenceRefs) {
      if (seenRefs.has(ref)) {
        throw new CandidateTriageError(
          'duplicate_evidence_ref',
          `Duplicate evidence reference on candidate ${candidate.candidateId}: ${ref}.`,
        );
      }
      seenRefs.add(ref);
    }
  }

  const normalizedPolicy = {
    id: policy.id,
    version: policy.version,
    requireMeasurementReadinessForClasses: [...policy.requireMeasurementReadinessForClasses].sort(asciiCompare),
    allowMediumEffortReviewNow: policy.allowMediumEffortReviewNow,
  };

  const items = candidates
    .map((candidate) => classifyCandidate(candidate, policy, measurementRequiredSet))
    .sort((left, right) => {
      const bucketDiff = BUCKET_ORDER[left.bucket] - BUCKET_ORDER[right.bucket];
      if (bucketDiff !== 0) return bucketDiff;
      const idDiff = asciiCompare(left.candidateId, right.candidateId);
      if (idDiff !== 0) return idDiff;
      return left.candidateRevision - right.candidateRevision;
    });

  const triageId = 'candidate-triage:' + hashCanonicalJson({
    policy: normalizedPolicy,
    items,
  });

  return {
    triageId,
    policy: normalizedPolicy,
    items,
    limitations: CANDIDATE_TRIAGE_LIMITATIONS,
  };
}
