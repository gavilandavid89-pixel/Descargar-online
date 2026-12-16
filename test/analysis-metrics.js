'use strict';

function buildAnalysisMetrics({
  formats = [],
  elapsedMs = null,
  providerElapsedMs = null,
  enrichment = null,
  totalAnalysisElapsedMs = null,
  failureCode = null,
  failureReason = null
} = {}) {
  const finiteOrNull = value => value == null ? null : (Number.isFinite(Number(value)) ? Number(value) : null);
  const list = Array.isArray(formats) ? formats : [];
  const usableFormats = list.filter(format =>
    format && (format.formatId || format.url || format.quality || Number(format.width) > 0 || Number(format.height) > 0)
  );
  const outcome = usableFormats.length === 0
    ? 'no_result'
    : usableFormats.length < list.length
      ? 'partial'
      : 'analyzed';

  const verified = usableFormats.filter(format =>
    format.metadataVerified === true ||
    (Number(format.detectedWidth || 0) > 0 && Number(format.detectedHeight || 0) > 0)
  ).length;

  let enrichmentOutcome = 'not_applicable';
  if (enrichment && Number(enrichment.total || 0) > 0) {
    const total = Number(enrichment.total);
    const completed = Number(enrichment.completed || 0);
    const failed = Number(enrichment.failed || 0);
    const enrichmentVerified = Number(enrichment.verified ?? verified);
    const pending = Math.max(0, total - completed);
    enrichmentOutcome = pending > 0
      ? 'incomplete'
      : failed === 0
        ? 'complete'
        : enrichmentVerified > 0
          ? 'partial'
          : 'failed';
  }

  return {
    outcome,
    usableFormats: usableFormats.length,
    returnedFormats: list.length,
    verifiedFormats: verified,
    metadataVerifiedFormats: verified,
    unverifiedFormats: Math.max(0, usableFormats.length - verified),
    elapsedMs: finiteOrNull(elapsedMs),
    providerElapsedMs: finiteOrNull(providerElapsedMs),
    enrichmentOutcome,
    enrichmentVerifiedFormats: enrichment ? Number(enrichment.verified || 0) : 0,
    enrichmentFailedFormats: enrichment ? Number(enrichment.failed || 0) : 0,
    firstUsefulResponseMs: finiteOrNull(elapsedMs),
    totalAnalysisElapsedMs: finiteOrNull(totalAnalysisElapsedMs) ?? finiteOrNull(elapsedMs),
    enrichmentElapsedMs: enrichment ? finiteOrNull(enrichment.elapsedMs) : null,
    failureCode: outcome === 'no_result' ? (failureCode || 'NO_USABLE_FORMATS') : null,
    failureReason: outcome === 'no_result' ? (failureReason || null) : null
  };
}

module.exports = { buildAnalysisMetrics };
