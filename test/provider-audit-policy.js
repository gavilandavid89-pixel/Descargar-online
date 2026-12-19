'use strict';
const { getPlatformProviderPolicy } = require('../platform-provider-policy');
const PROVIDER_ATTEMPT_TIMEOUT_MS = 120000;
const ADULT_EXTRA_AUDIT_PLATFORMS = new Set([
  'redtube', 'youporn', 'spankbang', 'eporner', 'tnaflix', 'xnxx'
]);
function getAuditProviderPlan(platform) {
  const key = ADULT_EXTRA_AUDIT_PLATFORMS.has(String(platform).toLowerCase()) ? 'adult_extra' : platform;
  const policy = getPlatformProviderPolicy(key);
  if (policy.primary === 'gendownload') return ['gendownload'];
  return [policy.primary, ...policy.fallbacks].filter((provider, index, all) => all.indexOf(provider) === index);
}
module.exports = { PROVIDER_ATTEMPT_TIMEOUT_MS, getAuditProviderPlan };
