import { authenticatedAuthority, type AuthenticatedPrincipal } from '../authentication/principal.js';
import type { ScopedCollectionProgressReader } from '../persistence/repository.js';
import { parseProgressInput, parseProgressOutput, type ProgressOutput } from './capability-registry.js';

export type ProgressErrorCode = 'invalid_request' | 'unauthenticated' | 'not_found' | 'method_not_allowed';
export class ProgressError extends Error {
  override name = 'ProgressError';
  constructor(readonly code: ProgressErrorCode) { super(code); }
}
export interface ProgressApplication {
  getCollectionProgress(principal: AuthenticatedPrincipal, input: unknown): Promise<ProgressOutput>;
}
export function createCollectionProgressService(reader: ScopedCollectionProgressReader): ProgressApplication {
  return {
    async getCollectionProgress(principal, value) {
      const authority = authenticatedAuthority(principal);
      if (!authority) throw new ProgressError('unauthenticated');
      let input;
      try { input = parseProgressInput(value); }
      catch { throw new ProgressError('invalid_request'); }
      const tenantId = authority.principal.tenantId;
      const { collectionId, siteId, siteScopeRevisionId, providerId, providerConnectionId } = input;
      if (!authority.readGrants.some((grant) =>
        grant.scope.tenantId === tenantId && grant.scope.siteId === siteId
        && grant.scope.siteScopeRevisionId === siteScopeRevisionId
        && grant.providerId === providerId && grant.providerConnectionId === providerConnectionId)) {
        throw new ProgressError('not_found');
      }
      let result;
      try {
        result = await reader.getScopedCollectionProgress(authority.context, {
          collectionId, scope: { tenantId, siteId, siteScopeRevisionId }, providerId, providerConnectionId,
        });
      } catch { throw new Error('Progress storage boundary failed'); }
      if (result === null) throw new ProgressError('not_found');
      return parseProgressOutput(result);
    },
  };
}
