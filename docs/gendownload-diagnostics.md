# GenDownload upstream diagnostics

The isolated diagnostic runner is intentionally separate from the downloader's production request path:

```bash
node scripts/gendownload-diagnostic.js
```

It performs one `GET /api/health` followed by two independent `POST /api/extract` requests for the YouTube test URLs maintained in the script. Each extraction has a bounded timeout (45 seconds by default; configurable with `GENDOWNLOAD_DIAGNOSTIC_TIMEOUT_MS`, capped at 90 seconds).

The output separates:
- DNS lookup, TCP connect, TLS handshake and time to response headers (TTFB).
- Response-body duration, byte count, HTTP status, content type and JSON parse outcome.
- Health response keys, queue running/waiting counts and a safely summarized proxy-pool object when present.
- Extraction metadata shape, format count, format types, labels and non-URL format keys. A short, sanitized provider error message is retained for failed JSON responses (URLs, query strings and credential-like values are redacted).

**Security:** the runner never prints submitted URLs, signed stream URLs, tokens, cookies or raw response bodies. The JSON artifact contains only the sanitized summary.

## GitHub Actions

The `GenDownload upstream diagnostics` workflow runs for pull requests targeting `main` and can also be started manually with `workflow_dispatch`. It uploads the sanitized report as a short-lived artifact.

A GitHub-hosted runner tests the provider from GitHub's network. It does **not** represent Render's outbound network path. Compare its timings with Render only after running the same script from a shell attached to the Render service (or a temporary, isolated diagnostic worker). The currently connected Render controls expose logs and service management, but not an interactive container shell; therefore this repository workflow cannot itself claim a Render-network measurement. Do not add a public unauthenticated diagnostic route to the production web service.

## Provider error responses

The public API documentation describes successful JSON responses but does not define an error-body schema or map HTTP error codes to causes. The application now reads at most 4 KiB from non-2xx extraction responses, extracts only a short error/code field, and redacts URLs, query strings and credential-like values before logging. Raw provider error bodies are never logged. This instrumentation is intended to distinguish a video-specific rejection (for example, an unavailable item) from a provider-side failure on the next reproducible 422.

The documentation's health example includes queue counts, but the measured response in the diagnostic run contained only `{"ok":true}`. Treat queue/proxy fields as optional rather than assuming they are always returned.

## Reading results

- Health endpoint failure plus extraction failure: likely broad provider reachability/availability issue, subject to repeat testing.
- Health succeeds but both extracts stall before headers: extraction path, upstream queue or provider-side worker/proxy issue is more likely than basic DNS/TLS reachability.
- Headers arrive but body stalls: response streaming/body delivery issue.
- One URL succeeds and one fails: investigate the video-specific extraction path.
- GitHub succeeds while Render fails: investigate Render DNS/egress/network path or source-IP treatment.
- Both networks fail similarly: provider-side degradation or a changed YouTube extraction dependency becomes more likely.

A single run is evidence, not proof of a global outage. Repeat before classifying an incident.
