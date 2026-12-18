'use strict';

(function attachShareTarget(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MediaGrabShareTarget = api;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function createShareTarget() {
  const PRIVATE_QUERY_KEY = /^(?:access_?token|refresh_?token|auth|authorization|cookie|session|sid|jwt|token|signature|sig|key|expires|x-amz-.+|x-goog-.+)$/i;
  const TRACKING_QUERY_KEY = /^(?:utm_.+|fbclid|gclid|igshid|feature)$/i;
  const URL_PATTERN = /https?:\/\/[^\s<>\"']+/gi;

  function normalizeSharedUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const candidate = value.trim().replace(/^[([{<]+/, '').replace(/[)\\]}>.,!?;:]+$/, '');
    let parsed;
    try { parsed = new URL(candidate); } catch { return null; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) if (PRIVATE_QUERY_KEY.test(key) || TRACKING_QUERY_KEY.test(key)) parsed.searchParams.delete(key);
    return parsed.toString();
  }

  function extractSharedUrl(payload = {}) {
    for (const field of ['url', 'text', 'title']) {
      const value = payload[field];
      if (typeof value !== 'string' || !value.trim()) continue;
      const candidates = value.match(URL_PATTERN) || [value.trim()];
      for (const candidate of candidates) { const normalized = normalizeSharedUrl(candidate); if (normalized) return normalized; }
    }
    return null;
  }
  return Object.freeze({normalizeSharedUrl, extractSharedUrl});
});
