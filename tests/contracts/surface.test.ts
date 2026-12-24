import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { wireSchemas } from '../../src/contracts/wire.js';

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : [path];
  });
}

function assertLocalSource(path: string, content: string): void {
    const mcpSeam = /src[\\/]service[\\/]mcp\.ts$/.test(path);
    assert.match(path, /\.ts$/);
    for (const match of content.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)) {
      const specifier = match[1]!;
      const sqliteAdapter = /src[\\/]persistence[\\/](sqlite|migrations)\.ts$/.test(path)
        || /src[\\/]review[\\/]sqlite\.ts$/.test(path);
      const runtimePortability = /src[\\/]runtime[\\/]portable-runtime\.ts$/.test(path);
      const runtimeBuiltins = ['node:fs', 'node:path', 'node:sqlite'];
      assert.ok(specifier.startsWith('.') || ['zod', 'node:crypto', 'node:util'].includes(specifier)
        || (sqliteAdapter && specifier === 'node:sqlite')
        || (runtimePortability && runtimeBuiltins.includes(specifier))
        || (mcpSeam && specifier === '@modelcontextprotocol/server'), `${path}: unexpected import ${specifier}`);
      if (/src[\\/](contracts|domain|lib)[\\/]/.test(path)) assert.doesNotMatch(specifier, /persistence/, 'Core must remain independent of storage');
    }
    const exactSdkCall = 'const result = await sdk.fetch(request, { parsedBody: body });';
    const checked = mcpSeam ? content.replace(exactSdkCall, '') : content;
    assert.doesNotMatch(checked, /\b(?:fetch|WebSocket|XMLHttpRequest|require)\s*\(|\bimport\s*\(/, `${path}: dynamic/network capability`);
}

test('production surface is local-only; SQLite/filesystem access is confined to authorized local/admin seams', () => {
  for (const path of sourceFiles('src')) assertLocalSource(path, readFileSync(path, 'utf8'));
});

test('only the named in-process SDK call and server import are admitted', () => {
  const path = 'src/service/mcp.ts';
  const exact = "import { createMcpHandler } from '@modelcontextprotocol/server'; const result = await sdk.fetch(request, { parsedBody: body });";
  assert.doesNotThrow(() => assertLocalSource(path, exact));
  for (const invalid of [
    "fetch('https://synthetic.invalid')",
    "globalThis.fetch('https://synthetic.invalid')",
    "other.fetch(request)",
    "import { Client } from '@modelcontextprotocol/client'",
    "import { connect } from 'node:net'",
    "import('node:http')",
    "const result = await sdk.fetch(request, { parsedBody: body });",
  ]) assert.throws(() => assertLocalSource(path, exact + '\n' + invalid));
  assert.throws(() => assertLocalSource('src/operator/other.ts', exact));
});

test('all public wire schemas export with strict unknown-field and version constraints', () => {
  const entries = Object.entries(wireSchemas);
  assert.equal(entries.length, 11);
  for (const [name, schema] of entries) {
    const exported = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });
    // Native export must not fall back to permissive {} for unsupported schemas.
    assert.ok(Object.keys(exported).length > 1);
    if (name !== 'observationValue') {
      assert.equal(exported.additionalProperties, false, name);
      const properties = exported.properties as Record<string, { const?: unknown }>;
      assert.equal(properties['schemaVersion']?.const, '1.0', name);
    }
    const artifact = JSON.parse(readFileSync(join('schemas', `${name}.schema.json`), 'utf8')) as Record<string, unknown>;
    assert.equal(artifact['$id'], `urn:ldw:gas:wire:${name}:1.0`);
    assert.match(artifact['$comment'] as string, /cross-field checks/);
  }
});

test('fixtures are explicitly synthetic with only the approved fictitious tenant/site/provider identities', () => {
  const text = readFileSync('fixtures/synthetic/contracts.json', 'utf8');
  const fixture = JSON.parse(text) as { synthetic: boolean; records: Record<string, unknown> };
  assert.equal(fixture.synthetic, true);
  assert.equal(Object.keys(fixture.records).length, 28);
  assert.doesNotMatch(text, /https?:\/\/|mailto:|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|github_pat_|gh[pousr]_[A-Za-z0-9]+|-----BEGIN.*PRIVATE KEY/);
  let scopes = 0;
  function inspect(value: unknown): void {
    if (Array.isArray(value)) return value.forEach(inspect);
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'tenantId') {
        assert.ok(child === 'tenant-alpha' || child === 'tenant-beta');
        scopes += 1;
      }
      if (key === 'siteId') assert.ok(child === 'site-alpha' || child === 'site-beta');
      if (key === 'providerId' || key === 'providerConnectionId' || key === 'sourceRecordId') assert.match(child as string, /^synthetic-/);
      inspect(child);
    }
  }
  inspect(fixture.records);
  assert.ok(scopes > 0);
});
