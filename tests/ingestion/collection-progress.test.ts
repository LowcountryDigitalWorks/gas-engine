import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { issueAuthenticatedPrincipal, type AuthenticatedPrincipal } from '../../src/authentication/principal.js';
import { describeCollectionProgress, parseProgressInput, parseProgressOutput } from '../../src/service/capability-registry.js';
import { createCollectionProgressService, ProgressError } from '../../src/service/collection-progress.js';
import { createCollectionProgressHandler } from '../../src/service/http.js';
import { createIngestionService } from '../../src/ingestion/service.js';
import { canonicalJson, hashCanonicalJson } from '../../src/lib/canonical-json.js';
import { LocalEvidenceRepository } from '../../src/persistence/sqlite.js';
import { alpha, beta, batch, partedBatches, repository, sourceContext, temporaryDatabase } from '../persistence/helpers.js';
import { content, principal, synthetic } from './helpers.js';

function selector(value = batch()) {
  const { scope, providerId, providerConnectionId } = sourceContext(value);
  return { collectionId: value.collection.id, siteId: scope.siteId, siteScopeRevisionId: scope.siteScopeRevisionId, providerId, providerConnectionId };
}
function reader(value = batch()) {
  return issueAuthenticatedPrincipal({
    principalId: 'synthetic-progress-reader', tenantId: value.collection.scope.tenantId,
    grants: [], readGrants: [sourceContext(value)],
  });
}
function target(value = selector()) {
  const { collectionId, ...query } = value;
  return 'https://synthetic.invalid/v1/evidence/collections/' + collectionId + '/progress?' +
    Object.entries(query).map(([k, v]) => k + '=' + v).join('&');
}
function get(url = target(), options: RequestInit = {}) {
  return new Request(url, { headers: { Authorization: 'Bearer ' + synthetic.alphaCredential }, ...options });
}
test('complete, partial, absent and overlapping tenant identifiers remain distinct', async (t) => {
  const repo = await repository(t);
  const a = batch(), b = batch('beta');
  await repo.persistCollection(alpha, a);
  await repo.persistCollection(beta, b);
  const service = createCollectionProgressService(repo);
  assert.deepEqual(await service.getCollectionProgress(reader(a), selector(a)), await repo.getCollectionProgress(alpha, a.collection.id));
  assert.deepEqual(await service.getCollectionProgress(reader(b), selector(b)), await repo.getCollectionProgress(beta, b.collection.id));
  const parts = partedBatches(2, 1);
  await repo.persistCollection(alpha, parts[0]!);
  const partial = await service.getCollectionProgress(reader(), selector(parts[0]!));
  assert.equal(partial.complete, false);
  assert.equal(partial.partsPersisted, 1);
  await repo.persistCollection(alpha, parts[1]!);
  assert.equal((await service.getCollectionProgress(reader(), selector(parts[0]!))).complete, true);
  await assert.rejects(service.getCollectionProgress(reader(), { ...selector(), collectionId: 'missing' }), /not_found/);
});
test('forged identity, old ingestion-only and each wrong scope axis fail before reader call', async () => {
  let calls = 0;
  const service = createCollectionProgressService({ async getScopedCollectionProgress() { calls++; return null; } });
  const valid = reader();
  await assert.rejects(service.getCollectionProgress({ ...valid } as AuthenticatedPrincipal, selector()), /unauthenticated/);
  await assert.rejects(service.getCollectionProgress(principal('alpha'), selector()), /not_found/);
  for (const axis of ['siteId', 'siteScopeRevisionId', 'providerId', 'providerConnectionId'] as const) {
    await assert.rejects(service.getCollectionProgress(valid, { ...selector(), [axis]: 'wrong' }), /not_found/);
  }
  await assert.rejects(service.getCollectionProgress(valid, { ...selector(), tenantId: 'tenant-beta' }), /invalid_request/);
  assert.equal(calls, 0);
});
test('read-only principal cannot ingest and grants snapshot mutable caller input', async (t) => {
  const repo = await repository(t);
  const value = batch();
  const grant = sourceContext(value);
  const p = issueAuthenticatedPrincipal({ principalId: 'synthetic-reader', tenantId: 'tenant-alpha', grants: [], readGrants: [grant] });
  await assert.rejects(createIngestionService(repo).ingest(p, value.idempotencyKey, content(value)), /forbidden/);
  grant.providerId = 'wrong';
  await repo.persistCollection(alpha, value);
  assert.equal((await createCollectionProgressService(repo).getCollectionProgress(p, selector(value))).complete, true);
});
test('HTTP bounded errors, strict selectors, method, auth and abort', async (t) => {
  const repo = await repository(t);
  await repo.persistCollection(alpha, batch());
  const handler = createCollectionProgressHandler({ async authenticate(credential) { return credential === synthetic.alphaCredential ? reader() : null; } }, createCollectionProgressService(repo));
  const ok = await handler(get());
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  assert.equal(ok.headers.get('X-Content-Type-Options'), 'nosniff');
  for (const url of [target() + '&siteId=x', target() + '&tenantId=x', target() + '&extra=x', target().replace('siteId=', 'site%49d='), target() + '#x']) assert.equal((await handler(get(url))).status, 400);
  assert.equal((await handler(get(target(), { method: 'POST' }))).status, 405);
  assert.equal((await handler(get(target(), { headers: {} }))).status, 401);
  const controller = new AbortController(); controller.abort();
  assert.equal((await handler(get(target(), { signal: controller.signal }))).status, 400);
  const denied = await handler(get(target({ ...selector(), siteId: 'wrong' })));
  const absent = await handler(get(target({ ...selector(), collectionId: 'missing' })));
  assert.equal(denied.status, 404);
  assert.equal(await denied.text(), await absent.text());
});
test('descriptor generation deterministic, fresh and runtime rejects corrupt count relationships', () => {
  const a = describeCollectionProgress(), b = describeCollectionProgress();
  assert.deepEqual(a, b);
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(a.openapi.operation.operationId, a.mcp.name);
  assert.notEqual(a.policyDigest, a.schemaDigest);
  a.mcp.description = 'changed';
  assert.deepEqual(describeCollectionProgress(), b);
  assert.throws(() => parseProgressInput({ ...selector(), tenantId: 'x' }));
  const valid = { receivedCount: 2, persistedSources: 1, parts: 2, partsPersisted: 1, complete: false };
  assert.deepEqual(parseProgressOutput(valid), valid);
  for (const value of [{ ...valid, complete: true }, { ...valid, partsPersisted: 2 }, { ...valid, persistedSources: 3 }, { ...valid, receivedCount: 33 }]) assert.throws(() => parseProgressOutput(value));
});
test('unexpected reader and authenticator failures never leak underlying details', async () => {
  const service = createCollectionProgressService({ async getScopedCollectionProgress() { throw new ProgressError('not_found'); } });
  const handler = createCollectionProgressHandler({ async authenticate() { return reader(); } }, service);
  const result = await handler(get());
  assert.equal(result.status, 500);
  assert.deepEqual(await result.json(), { error: { code: 'internal_error' } });
  const badAuth = createCollectionProgressHandler({ async authenticate() { throw new Error('synthetic private detail'); } }, service);
  assert.deepEqual(await (await badAuth(get())).json(), { error: { code: 'internal_error' } });
});

// Corrupt only synthetic local storage, keeping foreign-key enforcement enabled.
test('scoped progress rejects count-preserving part gaps and overfull source groups', async (t) => {
  const database = temporaryDatabase(t);
  const repo = await repository(t, database);
  const parts = partedBatches(17, 16, '-corrupt-progress');
  await repo.persistCollection(alpha, parts[0]!);
  await repo.persistCollection(alpha, parts[1]!);
  const input = selector(parts[0]!);
  const service = createCollectionProgressService(repo);
  assert.equal((await service.getCollectionProgress(reader(), input)).complete, true);
  const db = database.track(new DatabaseSync(database.path, { enableForeignKeyConstraints: true }));
  db.prepare('UPDATE source_records SET part_index = 1 WHERE tenant_id = ? AND collection_id = ? AND part_index = 2')
    .run('tenant-alpha', input.collectionId);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((await repo.getCollectionProgress(alpha, input.collectionId))?.complete, true);
  await assert.rejects(service.getCollectionProgress(reader(), input), /Progress storage boundary failed/);
  db.prepare('UPDATE source_records SET part_index = 2 WHERE tenant_id = ? AND collection_id = ? AND id = ?')
    .run('tenant-alpha', input.collectionId, parts[1]!.sources[0]!.id);
  assert.equal((await service.getCollectionProgress(reader(), input)).complete, true);
  db.prepare('UPDATE source_records SET part_index = 1 WHERE tenant_id = ? AND collection_id = ? AND part_index = 2')
    .run('tenant-alpha', input.collectionId);
  db.prepare('UPDATE collection_parts SET part_index = 3 WHERE tenant_id = ? AND collection_id = ? AND part_index = 2')
    .run('tenant-alpha', input.collectionId);
  // Restore per-part bounds while retaining the impossible 1,3 sequence.
  db.prepare('UPDATE source_records SET part_index = 3 WHERE tenant_id = ? AND collection_id = ? AND id = ?')
    .run('tenant-alpha', input.collectionId, parts[1]!.sources[0]!.id);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((await repo.getCollectionProgress(alpha, input.collectionId))?.complete, true);
  await assert.rejects(service.getCollectionProgress(reader(), input), /Progress storage boundary failed/);
});

/** Test-only scheduling at the count-query boundary. The writer uses its own actual
 * repository connection; its synchronous transaction completes before the reader
 * continues. No production hook or private-handle access is introduced. */
test('scoped reader keeps its snapshot across an actual separate writer commit and delete', async (t) => {
  const database = temporaryDatabase(t);
  const repo = await repository(t, database);
  const control = database.track(new DatabaseSync(database.path, { enableForeignKeyConstraints: true }));
  assert.equal(control.prepare('PRAGMA journal_mode = WAL').get()?.['journal_mode'], 'wal');
  const writer = database.track(new LocalEvidenceRepository(database.path));
  const parts = partedBatches(2, 1, '-concurrent-progress');
  await writer.persistCollection(alpha, parts[0]!);
  const service = createCollectionProgressService(repo);
  const input = selector(parts[0]!);
  const identity = reader();
  const proto = DatabaseSync.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'prepare');
  assert.ok(descriptor);
  const prepare = proto.prepare;

  async function interleave<T>(mutation: () => Promise<T>) {
    let fired = false;
    let result: Promise<T> | undefined;
    Object.defineProperty(proto, 'prepare', {
      ...descriptor,
      value: function (this: DatabaseSync, sql: string) {
        if (!fired && sql.startsWith('SELECT c.received_count AS received, c.part_count AS parts,')) {
          fired = true;
          result = mutation(); // actual adapter write is synchronous before promise settlement
          // Observe any rejection immediately; it is still propagated below.
          void result.catch(() => {});
        }
        return prepare.call(this, sql);
      },
    });
    try {
      const progress = await service.getCollectionProgress(identity, input);
      assert.equal(fired, true, 'writer must run at the actual count-query boundary');
      assert.ok(result);
      const writeResult = await result;
      return { progress, writeResult };
    } finally {
      Object.defineProperty(proto, 'prepare', descriptor!);
    }
  }

  const advanced = await interleave(() => writer.persistCollection(alpha, parts[1]!));
  assert.equal(advanced.writeResult.complete, true);
  assert.deepEqual(advanced.progress, { receivedCount: 2, persistedSources: 1, parts: 2, partsPersisted: 1, complete: false });
  const completed = { receivedCount: 2, persistedSources: 2, parts: 2, partsPersisted: 2, complete: true };
  assert.deepEqual(await service.getCollectionProgress(identity, input), completed);
  const removed = await interleave(() => writer.deleteCollection(alpha, input.collectionId));
  assert.equal(removed.writeResult, true);
  assert.deepEqual(removed.progress, completed);
  await assert.rejects(service.getCollectionProgress(identity, input), /not_found/);
  assert.deepEqual(control.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(Object.getOwnPropertyDescriptor(proto, 'prepare'), descriptor);
});

test('default rollback journal preserves reader snapshot when competing commit rolls back', async (t) => {
  const database = temporaryDatabase(t);
  const repo = await repository(t, database);
  const control = database.track(new DatabaseSync(database.path, { enableForeignKeyConstraints: true }));
  assert.equal(control.prepare('PRAGMA journal_mode').get()?.['journal_mode'], 'delete');
  const writer = database.track(new LocalEvidenceRepository(database.path));
  const parts = partedBatches(2, 1, '-rollback-progress');
  await writer.persistCollection(alpha, parts[0]!);
  const service = createCollectionProgressService(repo);
  const input = selector(parts[0]!);
  const identity = reader();
  const proto = DatabaseSync.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'prepare');
  assert.ok(descriptor);
  const prepare = proto.prepare;
  let fired = false;
  let writeAttempt: Promise<unknown> | undefined;
  Object.defineProperty(proto, 'prepare', {
    ...descriptor,
    value: function (this: DatabaseSync, sql: string) {
      if (!fired && sql.startsWith('SELECT c.received_count AS received, c.part_count AS parts,')) {
        fired = true;
        writeAttempt = writer.persistCollection(alpha, parts[1]!);
        void writeAttempt.catch(() => {});
      }
      return prepare.call(this, sql);
    },
  });
  try {
    const before = await service.getCollectionProgress(identity, input);
    assert.equal(fired, true);
    assert.ok(writeAttempt);
    await assert.rejects(writeAttempt, (error: unknown) => {
      // SQLITE_BUSY (5); no retry or persistent journal configuration changes.
      assert.ok(error instanceof Error);
      assert.equal((error as Error & { errcode?: number }).errcode, 5);
      return true;
    });
    assert.deepEqual(before, { receivedCount: 2, persistedSources: 1, parts: 2, partsPersisted: 1, complete: false });
  } finally {
    Object.defineProperty(proto, 'prepare', descriptor);
  }
  // Existing adapter rolls back its failed transaction; an explicit subsequent
  // caller attempt can succeed once the original reader has finished.
  assert.equal((await service.getCollectionProgress(identity, input)).complete, false);
  assert.equal((await writer.persistCollection(alpha, parts[1]!)).complete, true);
  assert.deepEqual(await service.getCollectionProgress(identity, input),
    { receivedCount: 2, persistedSources: 2, parts: 2, partsPersisted: 2, complete: true });
  assert.deepEqual(control.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(Object.getOwnPropertyDescriptor(proto, 'prepare'), descriptor);
});

test('transport sanitizes unknown error codes and malformed exceptions', async () => {
  async function responseFor(error: unknown) {
    const handler = createCollectionProgressHandler({ async authenticate() { return reader(); } }, {
      async getCollectionProgress() { throw error; },
    });
    return handler(get());
  }
  for (const code of ['synthetic-private-detail', '__proto__', 'constructor', 'toString', '', undefined, 123, null]) {
    const error = new ProgressError('not_found');
    Object.defineProperty(error, 'code', { value: code });
    const result = await responseFor(error);
    assert.equal(result.status, 500);
    assert.deepEqual(await result.json(), { error: { code: 'internal_error' } });
  }
  let getterReads = 0;
  const accessor = new ProgressError('not_found');
  Object.defineProperty(accessor, 'code', { get() { getterReads++; throw new Error('synthetic-private-detail'); } });
  const revoked = Proxy.revocable(new ProgressError('not_found'), {});
  revoked.revoke();
  const trap = new Proxy(new ProgressError('not_found'), {
    getOwnPropertyDescriptor() { throw new Error('synthetic-private-detail'); },
  });
  for (const error of [accessor, revoked.proxy, trap]) {
    const result = await responseFor(error);
    assert.equal(result.status, 500);
    assert.deepEqual(await result.json(), { error: { code: 'internal_error' } });
  }
  assert.equal(getterReads, 0);
  for (const [code, status] of [['invalid_request', 400], ['unauthenticated', 401], ['not_found', 404], ['method_not_allowed', 405]] as const) {
    const result = await responseFor(new ProgressError(code));
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { error: { code } });
  }
});

test('scoped progress validates collection metadata integrity without decoding observation payloads', async (t) => {
  const database = temporaryDatabase(t);
  const repo = await repository(t, database);
  const value = batch('alpha', '-metadata-progress');
  await repo.persistCollection(alpha, value);
  const input = selector(value);
  const service = createCollectionProgressService(repo);
  const identity = reader();
  const expected = await service.getCollectionProgress(identity, input);
  const db = database.track(new DatabaseSync(database.path, { enableForeignKeyConstraints: true }));
  const hash = db.prepare('SELECT payload_hash FROM collections WHERE tenant_id = ? AND id = ?')
    .get('tenant-alpha', input.collectionId)?.['payload_hash'];
  assert.equal(typeof hash, 'string');
  const changedHash = hash === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
  const observationId = value.observations[0]!.record.id;
  const observationHash = db.prepare('SELECT payload_hash FROM observations WHERE tenant_id = ? AND id = ?')
    .get('tenant-alpha', observationId)?.['payload_hash'];
  assert.equal(typeof observationHash, 'string');
  const changedObservationHash = observationHash === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
  db.prepare('UPDATE observations SET payload_hash = ? WHERE tenant_id = ? AND id = ?')
    .run(changedObservationHash, 'tenant-alpha', observationId);
  await assert.rejects(repo.getObservation(alpha, observationId), /integrity mismatch/);
  assert.deepEqual(await service.getCollectionProgress(identity, input), expected);
  db.prepare('UPDATE collections SET payload_hash = ? WHERE tenant_id = ? AND id = ?')
    .run(changedHash, 'tenant-alpha', input.collectionId);
  const handler = createCollectionProgressHandler({ async authenticate() { return identity; } }, service);
  const response = await handler(get(target(input)));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: { code: 'internal_error' } });
  if (typeof hash !== 'string') throw new Error('Synthetic fixture hash missing');
  db.prepare('UPDATE collections SET payload_hash = ? WHERE tenant_id = ? AND id = ?')
    .run(hash, 'tenant-alpha', input.collectionId);
  assert.deepEqual(await service.getCollectionProgress(identity, input), expected);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('zero-source parts and maximum persisted-source bounds preserve exact progress meaning', async (t) => {
  const repo = await repository(t);
  const service = createCollectionProgressService(repo);
  const identity = reader();
  for (const state of ['complete', 'unavailable'] as const) {
    const value = batch('alpha', '-progress-' + state);
    value.sources = [];
    value.observations = [];
    value.collection.completeness = state === 'complete'
      ? { state, receivedCount: 0, expectedCount: 0 }
      : { state, receivedCount: 0, reason: 'Synthetic unavailable collection' };
    await repo.persistCollection(alpha, value);
    assert.deepEqual(await service.getCollectionProgress(identity, selector(value)),
      { receivedCount: 0, persistedSources: 0, parts: 1, partsPersisted: 1, complete: true });
  }
  const second = partedBatches(1, 1, '-empty-first-progress')[0]!;
  second.part = 2;
  second.parts = 2;
  const first = { ...structuredClone(second), part: 1, sources: [], observations: [] };
  await repo.persistCollection(alpha, first);
  assert.deepEqual(await service.getCollectionProgress(identity, selector(first)),
    { receivedCount: 1, persistedSources: 0, parts: 2, partsPersisted: 1, complete: false });
  await repo.persistCollection(alpha, second);
  assert.deepEqual(await service.getCollectionProgress(identity, selector(first)),
    { receivedCount: 1, persistedSources: 1, parts: 2, partsPersisted: 2, complete: true });
  const maximum = partedBatches(1024, 16, '-maximum-progress');
  assert.equal(maximum.length, 64);
  // Only source counts matter to this operation. No observations need to exist.
  for (const part of maximum) {
    part.observations = [];
    await repo.persistCollection(alpha, part);
    assert.deepEqual(await service.getCollectionProgress(identity, selector(part)),
      { receivedCount: 1024, persistedSources: 16 * part.part,
        parts: 64, partsPersisted: part.part, complete: part.part === 64 });
  }
});

test('failed later-part child insert leaves progress unchanged and retry succeeds', async (t) => {
  const repo = await repository(t);
  const parts = partedBatches(2, 1, '-atomic-progress');
  await repo.persistCollection(alpha, parts[0]!);
  const service = createCollectionProgressService(repo);
  const input = selector(parts[0]!);
  const identity = reader();
  const partial = { receivedCount: 2, persistedSources: 1, parts: 2, partsPersisted: 1, complete: false };
  assert.deepEqual(await service.getCollectionProgress(identity, input), partial);
  const broken = structuredClone(parts[1]!);
  broken.observations.push(structuredClone(broken.observations[0]!));
  await assert.rejects(repo.persistCollection(alpha, broken), /UNIQUE constraint/);
  assert.deepEqual(await service.getCollectionProgress(identity, input), partial);
  assert.equal(await repo.getSource(alpha, parts[1]!.sources[0]!.id), null);
  assert.equal(await repo.getObservation(alpha, parts[1]!.observations[0]!.record.id), null);
  assert.equal((await repo.persistCollection(alpha, parts[1]!)).complete, true);
  assert.deepEqual(await service.getCollectionProgress(identity, input),
    { receivedCount: 2, persistedSources: 2, parts: 2, partsPersisted: 2, complete: true });
});

test('structurally valid incomplete prefix is returned even when remaining capacity is insufficient', async (t) => {
  const repo = await repository(t);
  const parts = partedBatches(17, 16, '-unfinished-progress');
  assert.equal(parts.length, 2);
  const first = { ...structuredClone(parts[0]!), sources: [], observations: [] };
  assert.equal((await repo.persistCollection(alpha, first)).complete, false);
  const service = createCollectionProgressService(repo);
  const identity = reader();
  const input = selector(first);
  const progress = { receivedCount: 17, persistedSources: 0, parts: 2, partsPersisted: 1, complete: false };
  assert.deepEqual(await service.getCollectionProgress(identity, input), progress);
  assert.deepEqual(parseProgressOutput(progress), progress);
  const handler = createCollectionProgressHandler({ async authenticate() { return identity; } }, service);
  const response = await handler(get(target(input)));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), progress);
  // Existing writer rejects a final part with too few sources; no automatic repair.
  await assert.rejects(repo.persistCollection(alpha, parts[1]!), /final part must account/);
  assert.deepEqual(await service.getCollectionProgress(identity, input), progress);
});

test('generated machine descriptors and runtime scalar bounds agree on exact fields', () => {
  const d = describeCollectionProgress();
  type Shape = { type?: string; additionalProperties?: boolean; required?: string[];
    properties?: Record<string, Record<string, unknown>>; [key: string]: unknown };
  const input = d.mcp.inputSchema as Shape;
  const output = d.mcp.outputSchema as Shape;
  const names = ['collectionId', 'siteId', 'siteScopeRevisionId', 'providerId', 'providerConnectionId'].sort();
  const resultNames = ['receivedCount', 'persistedSources', 'parts', 'partsPersisted', 'complete'].sort();
  assert.equal(input.type, 'object');
  assert.equal(output.type, 'object');
  assert.equal(input.additionalProperties, false);
  assert.equal(output.additionalProperties, false);
  assert.deepEqual([...input.required!].sort(), names);
  assert.deepEqual(Object.keys(input.properties!).sort(), names);
  assert.deepEqual([...output.required!].sort(), resultNames);
  assert.deepEqual(Object.keys(output.properties!).sort(), resultNames);
  assert.deepEqual(d.openapi.operation.parameters.map((p) => p.name).sort(), names);
  const openapiOutput = d.openapi.operation.responses['200'].content['application/json'].schema as Shape;
  const fresh = describeCollectionProgress();
  assert.deepEqual(openapiOutput, output);
  assert.equal(canonicalJson(openapiOutput), canonicalJson(output));
  assert.notEqual(openapiOutput.properties, output.properties);
  assert.notEqual(openapiOutput.properties!.complete, output.properties!.complete);
  assert.notEqual((fresh.mcp.inputSchema as Shape).properties!.collectionId, input.properties!.collectionId);
  assert.notEqual((fresh.mcp.outputSchema as Shape).properties!.complete, output.properties!.complete);
  assert.notEqual(d.openapi.operation.parameters[0]!.schema, d.openapi.operation.parameters[1]!.schema);
  assert.notEqual(d.openapi.operation.parameters[0]!.schema, fresh.openapi.operation.parameters[0]!.schema);
  for (const p of d.openapi.operation.parameters) {
    assert.equal(p.required, true);
    assert.equal(p.in, p.name === 'collectionId' ? 'path' : 'query');
    const shape = input.properties![p.name]!;
    const parameter = p.schema as Record<string, unknown>;
    for (const key of ['type', 'minLength', 'maxLength', 'pattern']) assert.equal(parameter[key], shape[key], p.name + ':' + key);
    assert.equal(shape['type'], 'string');
    assert.equal(shape['minLength'], 1);
    assert.equal(shape['maxLength'], 128);
    assert.equal(typeof shape['pattern'], 'string');
    const pattern = new RegExp(String(shape['pattern']));
    for (const value of ['x', 'A.b_c:1-2', 'a'.repeat(128), '', '-x', 'x/y', 'x%20y', 'é', 'x\n', 'a'.repeat(129)]) {
      const schemaAccepts = value.length >= 1 && value.length <= 128 && pattern.test(value);
      let runtimeAccepts = true;
      try { parseProgressInput({ ...selector(), [p.name]: value }); } catch { runtimeAccepts = false; }
      assert.equal(runtimeAccepts, schemaAccepts, p.name + ':' + JSON.stringify(value));
    }
  }
  for (const [key, minimum, maximum] of [
    ['receivedCount', 0, 1024], ['persistedSources', 0, 1024],
    ['parts', 1, 64], ['partsPersisted', 1, 64],
  ] as const) {
    const field = output.properties![key]!;
    assert.equal(field['type'], 'integer');
    assert.equal(field['minimum'], minimum);
    assert.equal(field['maximum'], maximum);
  }
  assert.equal(output.properties!['complete']!['type'], 'boolean');
  assert.equal(d.policyDigest, hashCanonicalJson(d.policy));
  assert.equal(d.schemaDigest, hashCanonicalJson({ inputSchema: d.mcp.inputSchema, outputSchema: d.mcp.outputSchema }));
  assert.equal(d.policy.incomplete, 'does_not_guarantee_remaining_capacity_or_completion');
});
