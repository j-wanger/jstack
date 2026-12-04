import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTestPath } from '../lib/report.mjs';

test('isTestPath counts Xcode test targets and *Tests.swift, not names that only contain "test"', () => {
  for (const p of ['BBGeekTests/BriefCoverageTests.swift', 'App/BBGeekUITests/LaunchTests.swift', 'Sources/ParserTests.swift', 'BBGeekTests/Fixtures/brief.json', 'tests/test_x.py', 'src/a.test.ts', 'pkg/x_test.go']) {
    assert.ok(isTestPath(p), p);
  }
  for (const p of ['BBGeek/TestsView.swift', 'Contests/Contest.swift', 'BBGeek/SpeedTest.swift', 'BBGeek/Contests.swift', 'src/latest.ts', 'docs/attestation.md']) {
    assert.ok(!isTestPath(p), p);
  }
});
