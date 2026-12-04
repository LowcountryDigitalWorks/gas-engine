import { authenticatedAuthority, type IngestionAuthenticator } from '../authentication/principal.js';
import { parseProgressInput, parseProgressOutput, type ProgressInput } from './capability-registry.js';
import { ProgressError, type ProgressApplication, type ProgressErrorCode } from './collection-progress.js';

const statuses: Record<ProgressErrorCode, number> = {
  invalid_request: 400, unauthenticated: 401, not_found: 404, method_not_allowed: 405,
};
const keys = new Set(['siteId', 'siteScopeRevisionId', 'providerId', 'providerConnectionId']);
function parseTarget(url: URL): ProgressInput {
  const match = /^\/v1\/evidence\/collections\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/progress$/.exec(url.pathname);
  if (!match) throw new ProgressError('not_found');
  if (url.href.length > 2048 || url.href.includes('#') || url.username || url.password) throw new ProgressError('invalid_request');
  const values: Record<string, string> = { collectionId: match[1]! };
  for (const pair of url.search.slice(1).split('&')) {
    const m = /^([A-Za-z]+)=([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(pair);
    if (!m || !keys.has(m[1]!) || Object.hasOwn(values, m[1]!)) throw new ProgressError('invalid_request');
    values[m[1]!] = m[2]!;
  }
  try { return parseProgressInput(values); }
  catch { throw new ProgressError('invalid_request'); }
}
function response(status: number, body: unknown): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  };
  if (status === 401) headers['WWW-Authenticate'] = 'Bearer';
  if (status === 405) headers['Allow'] = 'GET';
  return new Response(JSON.stringify(body), { status, headers });
}
/** Fetch-style adapter, no listener or networking. URL normalization precedes this boundary. */
export function createCollectionProgressHandler(authenticator: IngestionAuthenticator, application: ProgressApplication): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      if (!(request instanceof Request) || request.signal.aborted) throw new ProgressError('invalid_request');
      const input = parseTarget(new URL(request.url));
      if (request.method !== 'GET') throw new ProgressError('method_not_allowed');
      const length = request.headers.get('Content-Length');
      if (request.body || (length !== null && length !== '0') || request.headers.has('Transfer-Encoding')) throw new ProgressError('invalid_request');
      const header = request.headers.get('Authorization');
      const match = header && header.length <= 1024 && /^Bearer +([A-Za-z0-9._~+\/-]+=*)$/i.exec(header);
      if (!match) throw new ProgressError('unauthenticated');
      let principal;
      try { principal = await authenticator.authenticate(match[1]!); }
      catch { throw new Error('Authentication boundary failed'); }
      if (request.signal.aborted) throw new ProgressError('invalid_request');
      if (principal === null) throw new ProgressError('unauthenticated');
      if (!authenticatedAuthority(principal)) throw new Error('Invalid authenticator result');
      const result = await application.getCollectionProgress(principal, input);
      if (request.signal.aborted) throw new ProgressError('invalid_request');
      return response(200, parseProgressOutput(result));
    } catch (error) {
      try {
        if (error instanceof ProgressError) {
          const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
          if (typeof code === 'string' && Object.hasOwn(statuses, code)) {
            const known = code as ProgressErrorCode;
            return response(statuses[known], { error: { code: known } });
          }
        }
      } catch { /* Malformed exception objects cannot override the bounded response. */ }
      return response(500, { error: { code: 'internal_error' } });
    } finally {
      try {
        if (request instanceof Request && request.body && !request.body.locked && !request.bodyUsed) void request.body.cancel().catch(() => {});
      } catch { /* Invalid transport object cannot override bounded response. */ }
    }
  };
}
