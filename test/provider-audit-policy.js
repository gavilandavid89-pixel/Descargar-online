'use strict';
const { getPlatformProviderPolicy } = require('../platform-provider-policy');
const PROVIDER_ATTEMPT_TIMEOUT_MS = 120000;
function getAuditProviderPlan(platform) {
  const policy = getPlatformProviderPolicy(platform);
  if (policy.primary === 'gendownload') return ['gendownload'];
  return [policy.primary, ...policy.fallbacks].filter((provider, index, all) => all.indexOf(provider) === index);
}
module.exports = { PROVIDER_ATTEMPT_TIMEOUT_MS, getAuditProviderPlan };
