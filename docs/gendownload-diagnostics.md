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
- Extraction metadata shape, format count, format types, labels and non-URL format keys.

**Security:** the runner never prints submitted URLs, signed stream URLs, tokens, cookies or raw response bodies. The JSON artifact contains only the sanitized summary.

## GitHub Actions

The `GenDownload upstream diagnostics` workflow runs on pushes to the isolated audit branch and can be run manually where GitHub permits workflow dispatch. It uploads the sanitized report as a short-lived artifact.

A GitHub-hosted runner tests the provider from GitHub's network. It does **not** represent Render's outbound network path. Compare its timings with Render only after running the same script from a shell attached to the Render service (or a temporary, isolated diagnostic worker). Do not add a public unauthenticated diagnostic route to the production web service.

## Reading results

- Health endpoint failure plus extraction failure: likely broad provider reachability/availability issue, subject to repeat testing.
- Health succeeds but both extracts stall before headers: extraction path, upstream queue or provider-side worker/proxy issue is more likely than basic DNS/TLS reachability.
- Headers arrive but body stalls: response streaming/body delivery issue.
- One URL succeeds and one fails: investigate the video-specific extraction path.
- GitHub succeeds while Render fails: investigate Render DNS/egress/network path or source-IP treatment.
- Both networks fail similarly: provider-side degradation or a changed YouTube extraction dependency becomes more likely.

A single run is evidence, not proof of a global outage. Repeat before classifying an incident.
