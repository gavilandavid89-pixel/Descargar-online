'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('the real-download audit aggregator persists only explicitly confirmed unsupported platforms', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-exclusion-aggregate-'));
    try {
        const artifacts = path.join(root, 'artifacts');
        const reportDir = path.join(artifacts, 'platform-e2e-tube8');
        fs.mkdirSync(reportDir, { recursive: true });
        const reportPath = path.join(reportDir, 'platform-download-audit-tube8.json');
        const registryPath = path.join(root, 'platform-audit-exclusions.json');
        fs.writeFileSync(reportPath, JSON.stringify({
            results: [
                { platform: 'tube8', supportClassification: { status: 'unsupported' } },
                { platform: 'spankbang', supportClassification: { status: 'inconclusive' } }
            ]
        }));
        fs.writeFileSync(registryPath, JSON.stringify({ schemaVersion: 1, unsupportedPlatforms: [] }));
        const script = path.join(__dirname, 'merge-platform-audit-exclusions.js');
        const run = spawnSync(process.execPath, [script, artifacts, registryPath], { encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr);
        const updated = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
        assert.deepEqual(updated.unsupportedPlatforms, ['tube8']);
        assert.match(run.stdout, /tube8/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
