# GenDownload: preselection quality analysis

## Required behavior

Before showing quality choices, the server should inspect the actual GenDownload stream URLs with FFprobe and derive the real video dimensions when the inspection succeeds. Provider labels or declared dimensions are not a substitute for detected metadata. If any FFprobe inspection fails, abort the remaining batch and immediately return GenDownload's original formats, marked as unverified; never hold the visitor until the analysis budget expires merely to return the same provider data. The browser must not expose an internal "unverified" state as a quality choice.

## Slow signed-CDN responses

GenDownload's signed CDN has been observed to complete DNS, TCP and TLS promptly but delay its first HTTP response headers for roughly 37 seconds. A short response-header timeout (for example, 5 seconds) incorrectly treats this slow response as a dead host and prevents FFprobe from identifying the formats before the user chooses.

Current limits are intentionally generous:

- 45 seconds for the first upstream HTTP response headers.
- The header timer is cleared as soon as the response callback receives headers. Fast responses continue immediately; they do not wait for the 45-second ceiling.
- 60 seconds for an individual FFprobe operation, including reading enough stream data to identify metadata.
- 120 seconds by default for the complete format-analysis batch (configurable up to 180 seconds), including waiting for the shared FFprobe semaphore and processing multiple batches.
- Up to four concurrent remote probes, with the process-wide semaphore still enforcing the global cap.

The timeout is a ceiling, not a delay: each request proceeds as soon as DNS/TLS/HTTP/FFprobe work completes. Do not add sleeps or wait out the timeout after a successful response. The 120-second batch budget is only a hard upper bound for successful analysis; the first probe failure cancels the remaining work and falls back immediately to GenDownload's original list.

## Safety and correctness invariants

- Keep the HTTPS host allowlist, public-IP pinning, bounded byte reads, redirect validation, and shared concurrency semaphore.
- Keep the host circuit breaker for a genuine no-headers timeout so queued URLs on a demonstrably unresponsive host do not waste the entire analysis budget.
- Do not issue speculative HEAD or extra Range requests to signed GenDownload URLs.
- Do not use provider quality labels as verified dimensions when FFprobe fails.
- Do not download the full media or start a user-selected download merely to populate the quality list.
- Preserve the user's selected format; a mismatch between a provider label and the final FFprobe dimensions must not silently trigger a second download.
- Reuse cached FFprobe metadata when valid; repeat probing only when metadata is missing, stale, insufficient, or the output was transformed.
- Keep final local FFprobe validation after download.

## Regression protection

Tests must protect the 45s header ceiling, 60s individual probe timeout, 120s batch budget, and immediate cancellation of the header timer when HTTP headers arrive. If these limits are changed, update this document and provide an E2E artifact showing that GenDownload formats are analyzed before quality selection on a slow signed-CDN response.
