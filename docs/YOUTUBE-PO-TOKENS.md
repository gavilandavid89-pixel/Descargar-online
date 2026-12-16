# YouTube extraction without account cookies

MediaGrab's yt-dlp runtime includes the upstream BgUtils PO Token provider (pinned to
2.0.0) and its local HTTP server. The provider is started with the application and
binds only to 127.0.0.1:4416. It is not exposed as a Render public port.

The standalone yt-dlp binary loads the plugin from
`/usr/local/bin/yt-dlp-plugins`. Its portable config selects the `mweb` player
client, for which the provider generates video-bound GVS PO tokens automatically.
The provider and plugin versions are pinned together to avoid compatibility drift.

YouTube is intentionally excluded from `cookieFileArgs`: neither
`YOUTUBE_COOKIES_FILE` nor the generic `YTDLP_COOKIES_FILE` is passed to
YouTube extraction. Other platforms retain their existing optional cookie-file
behavior.

The transcription path emits internal, content-free diagnostics indicating whether
the plugin loaded and whether it generated a token. It does not log token values,
cookies, request bodies, or media URLs.

## Important limitation

PO Tokens are not a universal replacement for IP reputation or authentication.
yt-dlp's PO Token guide explicitly warns that a generated token does not bypass
IP-based login restrictions; data-center IPs may still receive YouTube's bot
challenge. A failed extraction after successful token generation must therefore
be classified as an IP/access restriction, not as a Groq, FFmpeg, or token-provider
failure.

## Operational checks

- The provider must answer `GET http://127.0.0.1:4416/ping` before the app starts.
- The provider is stopped with the app process.
- Test from the actual Render service network before treating cookie-free YouTube
  extraction as supported.
- yt-dlp is the primary YouTube extractor. GenDownload is attempted sequentially
  only if yt-dlp cannot return downloadable formats; the two providers share a
  120-second extraction budget and are never raced in parallel.
- If YouTube still rejects the Render IP, GenDownload remains the independent
  fallback. Do not silently reintroduce account cookies or increase yt-dlp retries.
- When GenDownload is used, remote format probing is background-only, capped at
  15 seconds with two workers. Final dimensions and audio/video integrity are
  verified against the downloaded file before delivery.
