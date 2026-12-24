import { createMcpHandler, McpServer, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { authenticatedAuthority, type IngestionAuthenticator } from '../authentication/principal.js';
import { canonicalJson } from '../lib/canonical-json.js';
import { describeCollectionProgress, parseProgressInput, parseProgressOutput } from './capability-registry.js';
import { ProgressError, type ProgressApplication } from './collection-progress.js';

const maxBytes = 48 * 1024;
const methods = new Set(['server/discover', 'initialize', 'notifications/initialized', 'notifications/cancelled', 'tools/list', 'tools/call']);
const versions = new Set(['2026-07-28', '2025-11-25']);

class BoundaryError extends Error {
  constructor(readonly status: number) { super('MCP boundary rejected request'); }
}
function failure(status: number): Response {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (status === 401) headers.set('WWW-Authenticate', 'Bearer');
  if (status === 405) headers.set('Allow', 'POST');
  return new Response(JSON.stringify({ error: { code: status === 401 ? 'unauthenticated' : status === 500 ? 'internal_error' : 'invalid_request' } }), { status, headers });
}

async function boundedBytes(stream: ReadableStream<Uint8Array> | null, signal: AbortSignal, status: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!stream || stream.locked || signal.aborted) throw new BoundaryError(status);
  const reader = stream.getReader();
  const buffer = new Uint8Array(maxBytes);
  let size = 0;
  let done = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const item = await reader.read();
      if (signal.aborted) throw new BoundaryError(status);
      if (item.done) { done = true; return buffer.slice(0, size); }
      if (!(item.value instanceof Uint8Array)) throw new BoundaryError(status);
      if (item.value.byteLength > maxBytes - size) throw new BoundaryError(status === 400 ? 413 : status);
      buffer.set(item.value, size);
      size += item.value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!done) cancel();
    reader.releaseLock();
  }
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new BoundaryError(400);
  return value as Record<string, unknown>;
}
function schema<T>(parse: (value: unknown) => T, projection: Record<string, unknown>): StandardSchemaWithJSON<unknown, T> {
  return { '~standard': {
    version: 1, vendor: 'gas-engine',
    validate(value) {
      try { return { value: parse(value) }; }
      catch { return { issues: [{ message: 'invalid_request' }] }; }
    },
    jsonSchema: { input: () => structuredClone(projection), output: () => structuredClone(projection) },
  } };
}

/** Only the accepted read service. SDK owns protocol processing; this adapter
 * supplies trusted auth, strict transport bounds, and per-request isolation. */
export function createCollectionProgressMcpHandler(
  authenticator: IngestionAuthenticator, application: ProgressApplication, endpoint: string,
): (request: Request) => Promise<Response> {
  const target = new URL(endpoint);
  if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash || target.pathname !== '/mcp') {
    throw new Error('Invalid MCP endpoint');
  }
  return async (request) => {
    try {
      if (!(request instanceof Request) || request.signal.aborted || request.url !== target.href) throw new BoundaryError(400);
      let headerSize = 0;
      for (const [name, value] of request.headers) {
        headerSize += name.length + value.length;
        if (headerSize > 8192 || value.length > 2048) throw new BoundaryError(400);
      }
      const host = request.headers.get('host'), origin = request.headers.get('origin');
      if ((host !== null && host !== target.host) || (origin !== null && origin !== target.origin) || request.headers.has('mcp-session-id')) throw new BoundaryError(400);
      if (request.method !== 'POST') throw new BoundaryError(405);
      const header = request.headers.get('authorization');
      const match = header && header.length <= 1024 && /^Bearer +([A-Za-z0-9._~+\/-]+=*)$/i.exec(header);
      if (!match) throw new BoundaryError(401);
      const principal = await authenticator.authenticate(match[1]!);
      if (request.signal.aborted) throw new BoundaryError(400);
      if (principal === null) throw new BoundaryError(401);
      if (!authenticatedAuthority(principal)) throw new BoundaryError(500);
      const media = request.headers.get('content-type');
      const encoding = request.headers.get('content-encoding');
      if (!media || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(media) || (encoding !== null && encoding.toLowerCase() !== 'identity')) throw new BoundaryError(415);
      if (request.headers.has('transfer-encoding')) throw new BoundaryError(400);
      const length = request.headers.get('content-length');
      if (length !== null && !/^[0-9]{1,10}$/.test(length)) throw new BoundaryError(400);
      if (length !== null && Number(length) > maxBytes) throw new BoundaryError(413);
      if (request.bodyUsed) throw new BoundaryError(400);
      const raw = await boundedBytes(request.body, request.signal, 400);
      if (length !== null && Number(length) !== raw.byteLength) throw new BoundaryError(400);
      let body: Record<string, unknown>;
      try {
        body = object(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)));
        canonicalJson(body);
      } catch { throw new BoundaryError(400); }
      if (body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !methods.has(body.method)
        || Object.keys(body).some(k => !['jsonrpc','id','method','params'].includes(k))) throw new BoundaryError(400);
      // Restrict reflected identifiers to SDK-generated numeric IDs and discovery probes.
      const notification = body.method.startsWith('notifications/');
      if (notification ? Object.hasOwn(body, 'id') : !(Number.isSafeInteger(body.id) && Number(body.id) >= 0)
        && !(body.method === 'server/discover' && typeof body.id === 'string' && /^server-discover-probe-[0-9]{1,9}$/.test(body.id))) throw new BoundaryError(400);
      const version = request.headers.get('mcp-protocol-version');
      if (version !== null && !versions.has(version)) throw new BoundaryError(400);
      const methodHeader = request.headers.get('mcp-method'), nameHeader = request.headers.get('mcp-name');
      if (methodHeader !== null && methodHeader !== body.method) throw new BoundaryError(400);
      if (nameHeader !== null && (body.method !== 'tools/call' || nameHeader !== 'get_collection_progress')) throw new BoundaryError(400);
      if (body.method === 'tools/call') {
        const params = object(body.params);
        if (params.name !== 'get_collection_progress' || Object.keys(params).some(k => !['name','arguments','_meta'].includes(k))) throw new BoundaryError(400);
        try { parseProgressInput(params.arguments); } catch { throw new BoundaryError(400); }
      }
      const descriptor = describeCollectionProgress();
      const sdk = createMcpHandler(() => {
        const server = new McpServer({ name: 'gas-engine', version: '0.26.0' });
        server.registerTool(descriptor.mcp.name, {
          description: descriptor.mcp.description,
          inputSchema: schema(parseProgressInput, descriptor.mcp.inputSchema),
          outputSchema: schema(parseProgressOutput, descriptor.mcp.outputSchema),
          _meta: { policyDigest: descriptor.policyDigest, schemaDigest: descriptor.schemaDigest },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        }, async (input, context) => {
          const cancelled = () => request.signal.aborted || context.mcpReq.signal.aborted;
          try {
            if (cancelled()) throw new Error('cancelled');
            const output = parseProgressOutput(await application.getCollectionProgress(principal, parseProgressInput(input)));
            if (cancelled()) throw new Error('cancelled');
            return { content: [{ type: 'text', text: canonicalJson(output) }], structuredContent: output };
          } catch (e) {
            const code = cancelled() ? 'cancelled' : e instanceof ProgressError && e.code === 'not_found' ? 'not_found' : 'internal_error';
            return { isError: true, content: [{ type: 'text', text: code }] };
          }
        });
        return server;
      }, { legacy: 'reject', keepAliveMs: 0, maxRequestBodySize: maxBytes });
      let response: Response;
      try {
        const result = await sdk.fetch(request, { parsedBody: body });
        if (request.signal.aborted) { void result.body?.cancel().catch(() => {}); throw new BoundaryError(400); }
        if (result.status === 202 && !result.body) {
          response = new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
        } else {
          if (result.status !== 200) { void result.body?.cancel().catch(() => {}); throw new BoundaryError(400); }
          const bytes = await boundedBytes(result.body, request.signal, 500);
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          const type = result.headers.get('content-type') ?? '';
          // No subscription, progress or arbitrary error stream is admitted. Validate
          // terminal SDK framing without replacing successful protocol messages.
          const frames = type.startsWith('application/json') ? [text] : type.startsWith('text/event-stream')
            ? text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()) : [];
          if (frames.length !== 1) throw new BoundaryError(500);
          const envelope = object(JSON.parse(frames[0]!));
          if (Object.hasOwn(envelope, 'error') || !Object.hasOwn(envelope, 'result')) throw new BoundaryError(400);
          // The SDK may produce its own diagnostic tool errors; only our fixed
          // non-echo business error results may cross this boundary.
          const value = object(envelope.result);
          if (value.isError === true) {
            const content = value.content;
            if (!Array.isArray(content) || content.length !== 1 || !['not_found','internal_error','cancelled'].includes(String(object(content[0]).text))) throw new BoundaryError(400);
          }
          if (request.signal.aborted) throw new BoundaryError(400);
          response = new Response(bytes, { status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
        }
      } finally { await sdk.close(); }
      if (request.signal.aborted) throw new BoundaryError(400);
      return response;
    } catch (e) {
      return failure(e instanceof BoundaryError ? e.status : 500);
    } finally {
      try { if (request instanceof Request && request.body && !request.body.locked && !request.bodyUsed) void request.body.cancel().catch(() => {}); } catch { /* bounded error */ }
    }
  };
}
