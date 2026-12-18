'use strict';

(function attachShareTarget(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MediaGrabShareTarget = api;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function createShareTarget() {
  const PRIVATE_QUERY_KEY = /^(?:access_?token|refresh_?token|auth|authorization|cookie|session|sid|jwt|token|signature|sig|key|expires|x-amz-.+|x-goog-.+)$/i;
  const TRACKING_QUERY_KEY = /^(?:utm_.+|fbclid|gclid|igshid|feature)$/i;
  const URL_PATTERN = /https?:\/\/[^\s<>\"']+/gi;
  const MAX_FIELD_LENGTH = 500;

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

  function redactUrl(value) {
    let parsed;
    try { parsed = new URL(value); } catch { return '[URL no válida]'; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '[URL no HTTP(S)]';
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (PRIVATE_QUERY_KEY.test(key)) parsed.searchParams.set(key, '[redactado]');
    }
    return parsed.toString();
  }

  function safePreview(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    let safe = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    safe = safe.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/gi, '$1 [redactado]');
    safe = safe.replace(URL_PATTERN, candidate => redactUrl(candidate.replace(/[)\\]}>.,!?;:]+$/, '')));
    return safe.length > MAX_FIELD_LENGTH ? safe.slice(0, MAX_FIELD_LENGTH) + '…' : safe;
  }

  function describeSharedPayload(payload = {}) {
    const fields = {};
    for (const name of ['url', 'text', 'title']) {
      const value = typeof payload[name] === 'string' ? payload[name] : '';
      fields[name] = {
        present: Boolean(value.trim()),
        length: value.length,
        preview: safePreview(value)
      };
    }
    return Object.freeze({ fields });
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
  return Object.freeze({normalizeSharedUrl, extractSharedUrl, describeSharedPayload});
});
