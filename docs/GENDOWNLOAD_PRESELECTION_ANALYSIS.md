# GenDownload: progressive quality analysis

## Required behavior

Return GenDownload's original video and audio choices as soon as the provider response has been validated. Do not wait for remote FFprobe before responding or showing the formats. Start FFprobe as an independent background analysis with a hard 120-second ceiling.

The browser may show a small activity indicator while the analysis runs. As each format finishes, publish its detected dimensions immediately and refresh only that format's metadata. Do not hold completed formats for the slowest format. If a probe fails, stop the remaining batch promptly and keep every original GenDownload choice available. Do not show an internal "unverified" label as a user-facing quality state.

Provider labels and declared dimensions are retained only as provider-reported information. They must never be treated as detected dimensions. The final downloaded file still receives authoritative local FFprobe validation.

## Background job lifecycle

- `POST /api/info` and `POST /api/formats` return the provider's choices without waiting for FFprobe.
- A diagnostic ID identifies the independent background analysis.
- `GET /api/formats/analysis/:diagnosticId` returns current progress and the latest per-format snapshot.
- `POST /api/formats/analysis/:diagnosticId/cancel` stops only the remote metadata analysis.
- The download request carries the analysis ID and cancels that job on the server before preparing the download. Cancelling analysis must never cancel or delay the selected download.
- Public format tokens remain stable during progressive updates and are bound to the exact extraction snapshot that created them. A later analysis of the same URL cannot substitute its signed stream URL or metadata into an earlier selection.
- Each diagnostic gets its own cloned cache snapshot and controller. Two requests for the same URL must not share mutable format metadata or cancel one another.
- Late probe results are ignored after cancellation. If FFprobe completes between the user's click and the download request, the selected internal format ID still resolves to that exact format rather than being rejected because its metadata changed.

The browser receives the provider's original list immediately. It does not receive signed stream URLs or raw internal extractor IDs. Failed probes also retain sanitized phase diagnostics (DNS, TCP, TLS, response headers, first byte, FFprobe, upstream status/bytes and request count) so a YouTube failure can be attributed to a concrete stage without logging signed URLs.

## Slow signed-CDN responses

GenDownload's signed CDN has been observed to complete DNS, TCP and TLS promptly but delay its first HTTP response headers for roughly 37 seconds. A short response-header timeout (for example, 5 seconds) incorrectly treats this slow response as a dead host.

Current limits are intentionally generous:

- 45 seconds for the first upstream HTTP response headers.
- The header timer is cleared as soon as the response callback receives headers. Fast responses continue immediately; they do not wait for the 45-second ceiling.
- 60 seconds for an individual FFprobe operation, including reading enough stream data to identify metadata.
- 120 seconds for the complete background analysis, including waiting for the shared FFprobe semaphore and processing multiple batches.
- Up to four concurrent remote probes, with the process-wide semaphore still enforcing the global cap.

The timeout is a ceiling, not a delay: each request proceeds as soon as DNS/TLS/HTTP/FFprobe work completes. Do not add sleeps or wait out the timeout after a successful response. If the 120-second ceiling is reached, stop the analysis and preserve the provider's original choices.

## Safety and correctness invariants

- Keep the HTTPS host allowlist, public-IP pinning, bounded byte reads, redirect validation, and shared concurrency semaphore.
- Keep the host circuit breaker for a genuine no-headers timeout so queued URLs on a demonstrably unresponsive host do not waste the entire analysis budget.
- Do not issue speculative HEAD or extra Range requests to signed GenDownload URLs.
- Do not use provider quality labels as verified dimensions when FFprobe fails.
- Do not download the full media or start a user-selected download merely to populate the quality list.
- Preserve the user's selected format; a mismatch between a provider label and the final FFprobe dimensions must not silently trigger a second download.
- Reuse valid FFprobe metadata when appropriate; repeat probing only when metadata is missing, stale, insufficient, or the output was transformed.
- Keep final local FFprobe validation after download.

## Regression protection

Tests must protect the 45-second header ceiling, 60-second individual probe timeout, 120-second background budget, progressive per-format callbacks, cancellation isolation, exact format-token snapshot binding, and immediate cancellation when the user starts a download. E2E tests must confirm that the provider's formats appear before remote FFprobe completes and that a slow signed-CDN response does not delay the initial list.
