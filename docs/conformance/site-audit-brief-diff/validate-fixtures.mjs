#!/usr/bin/env node
/**
 * Zero-dependency Node 18+ validator for Site Audit Brief Diff conformance
 * fixtures (`gas-engine#181` P3).
 *
 * Usage:
 *   node docs/conformance/site-audit-brief-diff/validate-fixtures.mjs [--json]
 * Exit codes:
 *   0 = PASS
 *   1 = FAIL
 *   2 = USAGE / READ ERROR
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function isSyntheticOrigin(origin) {
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.example.test');
  } catch {
    return false;
  }
}

export function validateConformanceSuite(fixtures, expectations) {
  const errors = [];
  const add = (caseId, code, message) => {
    errors.push({ case_id: caseId, code, message });
  };

  if (!fixtures || !Array.isArray(fixtures.cases)) {
    return { ok: false, checked_cases: 0, errors: [{ case_id: '$', code: 'INVALID_FIXTURES', message: 'fixtures.cases must be an array.' }] };
  }
  if (!expectations || !Array.isArray(expectations.allowed_statuses) || !Array.isArray(expectations.required_case_coverage)) {
    return { ok: false, checked_cases: 0, errors: [{ case_id: '$', code: 'INVALID_EXPECTATIONS', message: 'expectations missing allowed_statuses or required_case_coverage.' }] };
  }

  const allowedStatuses = new Set(expectations.allowed_statuses);
  const seenIds = new Set();

  for (const c of fixtures.cases) {
    if (!c || typeof c.id !== 'string') {
      add('$', 'MISSING_CASE_ID', 'Each case must have a string id.');
      continue;
    }
    if (seenIds.has(c.id)) {
      add(c.id, 'DUPLICATE_CASE_ID', `Duplicate case id "${c.id}".`);
    }
    seenIds.add(c.id);

    const status = c.expect?.status;
    if (!allowedStatuses.has(status)) {
      add(c.id, 'INVALID_STATUS', `Expected status "${status}" not in allowed_statuses.`);
      continue;
    }

    for (const side of ['baseline', 'current']) {
      const snap = c[side];
      if (snap !== null && snap !== undefined) {
        if (!isSyntheticOrigin(snap.origin)) {
          add(c.id, 'NON_SYNTHETIC_ORIGIN', `${side}.origin "${snap.origin}" must use HTTPS and *.example.test.`);
        }
      }
    }

    if (status === 'ok') {
      if (!c.baseline || !c.current) {
        add(c.id, 'OK_REQUIRES_BOTH', 'ok case requires non-null baseline and current snapshots.');
        continue;
      }
      if (c.baseline.schema_version !== c.current.schema_version) {
        add(c.id, 'OK_SCHEMA_MISMATCH', 'ok case cannot have differing schema_version.');
      }
      if (c.baseline.collection_method !== c.current.collection_method) {
        add(c.id, 'OK_METHOD_MISMATCH', 'ok case cannot have differing collection_method.');
      }
      if (c.baseline.origin !== c.current.origin) {
        add(c.id, 'OK_ORIGIN_MISMATCH', 'ok case cannot have differing origins.');
      }
      const expectedDelta = c.current.score - c.baseline.score;
      if (c.expect.score_delta !== expectedDelta) {
        add(c.id, 'SCORE_DELTA_MISMATCH', `expect.score_delta ${c.expect.score_delta} != ${expectedDelta}.`);
      }
      const sortedAdded = [...(c.expect.added_ids ?? [])].sort();
      const sortedRemoved = [...(c.expect.removed_ids ?? [])].sort();
      if (JSON.stringify(sortedAdded) !== JSON.stringify(c.expect.added_ids ?? [])) {
        add(c.id, 'UNSORTED_ADDED_IDS', 'expect.added_ids must be sorted ascending.');
      }
      if (JSON.stringify(sortedRemoved) !== JSON.stringify(c.expect.removed_ids ?? [])) {
        add(c.id, 'UNSORTED_REMOVED_IDS', 'expect.removed_ids must be sorted ascending.');
      }
    } else if (status === 'unavailable') {
      if (c.baseline !== null && c.current !== null) {
        add(c.id, 'UNAVAILABLE_REQUIRES_NULL', 'unavailable case must have at least one null snapshot.');
      }
    } else if (status === 'not_comparable') {
      if (!c.baseline || !c.current) {
        add(c.id, 'NC_REQUIRES_BOTH', 'not_comparable case requires non-null baseline and current snapshots.');
        continue;
      }
      const reason = c.expect.reason;
      const reasonChecks = {
        schema_version_mismatch: c.baseline.schema_version !== c.current.schema_version,
        collection_method_mismatch: c.baseline.collection_method !== c.current.collection_method,
        origin_mismatch: c.baseline.origin !== c.current.origin,
        decloak_presence_mismatch: Boolean(c.baseline.decloak_present) !== Boolean(c.current.decloak_present),
      };
      if (!(reason in reasonChecks) || !reasonChecks[reason]) {
        add(c.id, 'NC_REASON_MISMATCH', `not_comparable reason "${reason}" does not match snapshot difference.`);
      }
    }
  }

  for (const reqId of expectations.required_case_coverage) {
    if (!seenIds.has(reqId)) {
      add(reqId, 'MISSING_REQUIRED_CASE', `Required coverage case "${reqId}" missing from fixtures.json.`);
    }
  }

  errors.sort((a, b) => a.case_id.localeCompare(b.case_id) || a.code.localeCompare(b.code));

  return {
    ok: errors.length === 0,
    checked_cases: fixtures.cases.length,
    errors,
  };
}

function runCli() {
  const jsonFlag = process.argv.includes('--json');
  let fixtures;
  let expectations;
  try {
    fixtures = JSON.parse(readFileSync(join(__dirname, 'fixtures.json'), 'utf8'));
    expectations = JSON.parse(readFileSync(join(__dirname, 'schema-expectations.json'), 'utf8'));
  } catch (err) {
    console.error(`Failed to read conformance JSON files: ${err.message}`);
    process.exit(2);
  }

  const result = validateConformanceSuite(fixtures, expectations);
  if (jsonFlag) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[${result.ok ? 'PASS' : 'FAIL'}] cases=${result.checked_cases} errors=${result.errors.length}`);
    for (const e of result.errors) {
      console.error(`  ${e.code} (${e.case_id}): ${e.message}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

if (import.meta.url === `file://${resolve(process.argv[1] ?? '')}`) {
  runCli();
}
