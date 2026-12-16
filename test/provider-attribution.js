'use strict';

function summarizeProviderEvidence(events, primaryName) {
  const list = Array.isArray(events) ? events : [];
  const primary = list.filter(event =>
    event.provider === primaryName &&
    (String(event.marker || '').includes('[provider response]') ||
      (String(event.marker || '').includes('[provider attempt success]') && event.role === 'primary'))
  ).at(-1) || null;
  const normalized = primaryName === 'yt-dlp'
    ? list.filter(event => String(event.marker || '').includes('[provider normalized]') && event.provider === primaryName).at(-1) || null
    : primary;
  const selection = list.filter(event =>
    String(event.marker || '').includes('[download selection]') &&
    typeof event.extractionProvider === 'string' && event.extractionProvider
  ).at(-1) || null;
  const selectedProvider = selection?.extractionProvider || null;
  const fallbackEvents = list.filter(event => {
    const marker = String(event.marker || '');
    return marker.includes('[provider fallback success]') ||
      marker.includes('[provider fallback failed]') ||
      marker.includes('[provider fallback skipped]') ||
      marker.includes('[provider attempt success]') && event.role === 'fallback' ||
      marker.includes('[extract provider success]') ||
      marker.includes('[cobalt extract fallback]') ||
      marker.includes('[extractor failed]') ||
      marker.includes('[youtube download fallback started]') ||
      marker.includes('[youtube download fallback success]') ||
      marker.includes('[youtube download fallback failed]');
  });
  const fallbackAttempts = fallbackEvents.map(event => {
    const marker = String(event.marker || '');
    const provider = event.provider || event.extractor ||
      (marker.includes('youtube download fallback') || marker.includes('extractor failed') ? 'yt-dlp' :
        marker.includes('cobalt') ? 'cobalt' : 'unknown');
    return {
      marker,
      provider,
      status: marker.includes('success') ? 'success' :
        marker.includes('started]') ? 'started' :
          marker.includes('skipped') ? 'skipped' : 'failed',
      elapsedMs: event.elapsedMs ?? null,
      formats: event.formats ?? null,
      reason: event.reason || event.message || event.detail || null
    };
  });
  const selectedFallbackSuccess = Boolean(
    selectedProvider && selectedProvider !== primaryName &&
    fallbackAttempts.some(attempt => attempt.provider === selectedProvider && attempt.status === 'success')
  );
  const youtubeDownloadFallbackSuccess = fallbackAttempts.some(attempt =>
    attempt.provider === 'yt-dlp' &&
    attempt.status === 'success' &&
    attempt.marker.includes('[youtube download fallback success]')
  );
  const rawFormats = Number(primary?.formats ?? 0);
  const normalizedFormats = Number(normalized?.formats ?? 0);
  return {
    primaryWorked: rawFormats > 0 && normalizedFormats > 0,
    rawFormats,
    normalizedFormats,
    elapsedMs: primary?.elapsedMs ?? null,
    selectedProvider,
    fallbackAttempts,
    fallbackUsed: selectedFallbackSuccess || youtubeDownloadFallbackSuccess,
    fallbackProvider: selectedFallbackSuccess ? selectedProvider :
      youtubeDownloadFallbackSuccess ? 'yt-dlp' : null
  };
}

module.exports = { summarizeProviderEvidence };
