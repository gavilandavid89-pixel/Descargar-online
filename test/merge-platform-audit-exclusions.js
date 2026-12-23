'use strict';

const fs = require('node:fs');
const path = require('node:path');

const artifactRoot = path.resolve(process.argv[2] || 'platform-e2e-artifacts');
const registryPath = path.resolve(process.argv[3] || path.join(__dirname, 'platform-audit-exclusions.json'));

function findReports(directory) {
    if (!fs.existsSync(directory)) return [];
    const results = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) results.push(...findReports(fullPath));
        else if (entry.isFile() && entry.name.endsWith('.json') && !entry.name.includes('exclusions')) {
            try {
                const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
                if (Array.isArray(parsed.results)) results.push(parsed);
            } catch {
                // Ignore non-report JSON artifacts; never infer unsupported from a malformed report.
            }
        }
    }
    return results;
}

const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
const existing = new Set(Array.isArray(registry.unsupportedPlatforms) ? registry.unsupportedPlatforms : []);
const confirmed = new Set();
for (const report of findReports(artifactRoot)) {
    for (const result of report.results) {
        if (result?.supportClassification?.status === 'unsupported' && result.platform) {
            confirmed.add(String(result.platform).toLowerCase());
        }
    }
}
const newlyUnsupported = [...confirmed].filter(platform => !existing.has(platform)).sort();
if (newlyUnsupported.length) {
    registry.unsupportedPlatforms = [...new Set([...existing, ...newlyUnsupported])].sort();
    registry.updatedAt = new Date().toISOString();
    fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n');
}
process.stdout.write(JSON.stringify({
    newlyUnsupportedPlatforms: newlyUnsupported,
    totalExcludedPlatforms: Array.isArray(registry.unsupportedPlatforms) ? registry.unsupportedPlatforms.length : 0
}, null, 2) + '\n');
