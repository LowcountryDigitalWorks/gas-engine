import { z } from 'zod';
import { identifier } from '../contracts/primitives.js';
import { canonicalJson, hashCanonicalJson } from '../lib/canonical-json.js';

export const progressOperation = 'get_collection_progress' as const;
export const progressPath = '/v1/evidence/collections/{collectionId}/progress' as const;
const input = z.strictObject({
  collectionId: identifier, siteId: identifier, siteScopeRevisionId: identifier,
  providerId: identifier, providerConnectionId: identifier,
});
const output = z.strictObject({
  receivedCount: z.number().int().min(0).max(1024),
  persistedSources: z.number().int().min(0).max(1024),
  parts: z.number().int().min(1).max(64),
  partsPersisted: z.number().int().min(1).max(64),
  complete: z.boolean(),
});
export type ProgressInput = z.infer<typeof input>;
export type ProgressOutput = z.infer<typeof output>;

export function parseProgressInput(value: unknown): ProgressInput {
  canonicalJson(value);
  return input.parse(value);
}
export function parseProgressOutput(value: unknown): ProgressOutput {
  canonicalJson(value);
  const v = output.parse(value);
  if (v.partsPersisted > v.parts || v.receivedCount > 16 * v.parts
    || v.persistedSources > v.receivedCount || v.persistedSources > 16 * v.partsPersisted
    || v.complete !== (v.partsPersisted === v.parts && v.persistedSources === v.receivedCount)
    || (v.partsPersisted === v.parts && !v.complete)) throw new Error('Invalid progress');
  return v;
}

/** Fresh projections; machine schema bounds do not replace runtime cross-field checks. */
export function describeCollectionProgress() {
  // Strip generator-only metadata at the trusted schema projection boundary.
  const inputSchema = structuredClone(z.toJSONSchema(input, { target: 'draft-2020-12' }));
  const outputSchema = structuredClone(z.toJSONSchema(output, { target: 'draft-2020-12' }));
  const parameterSchema = structuredClone(z.toJSONSchema(identifier, { target: 'draft-2020-12' }));
  const policy = {
    revision: 1, operation: progressOperation, authorization: 'exact_explicit_read_grant',
    tenant: 'authenticated_principal_only', deniedOrAbsent: 404,
    completion: 'persisted_parts_and_declared_sources_not_provider_coverage',
    incomplete: 'does_not_guarantee_remaining_capacity_or_completion',
    bounds: { maxParts: 64, sourcesPerPart: 16, maxSources: 1024 },
    consistency: 'same_read_snapshot_metadata_and_counts',
    crossFieldValidation: 'parseProgressOutput',
  };
  const parameters = Object.keys(input.shape).map((name) => ({
    name, in: name === 'collectionId' ? 'path' : 'query', required: true,
    schema: structuredClone(parameterSchema),
  }));
  return {
    operation: progressOperation, policy, policyDigest: hashCanonicalJson(policy),
    schemaDigest: hashCanonicalJson({ inputSchema, outputSchema }),
    openapi: {
      path: progressPath, method: 'get',
      operation: {
        operationId: progressOperation, parameters,
        responses: {
          '200': { description: 'Persisted collection progress', content: { 'application/json': { schema: outputSchema } } },
          '400': { description: 'Invalid input' }, '401': { description: 'Unauthenticated' },
          '404': { description: 'Unavailable or absent' }, '405': { description: 'Method not allowed' },
          '500': { description: 'Internal error' },
        },
      },
    },
    mcp: { name: progressOperation, description: 'Read persisted collection progress under an explicit scoped read grant. Incomplete does not guarantee remaining capacity or completion.',
      inputSchema, outputSchema: structuredClone(outputSchema) },
  };
}
