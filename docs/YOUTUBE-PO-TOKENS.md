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
- The yt-dlp PO Token runtime described here is used only by independent
  workflows that explicitly invoke yt-dlp, such as creator-profile/feed lookup
  and the separate transcription audio-source path. It does not participate in
  normal YouTube video format extraction or delivery.
- Normal YouTube video extraction and delivery use GenDownload exclusively.
  There is no yt-dlp fallback if GenDownload fails; this is the provider matrix
  documented in `PROVIDERS.md`. Do not silently reintroduce account cookies,
  cross-wire the independent workflows, or increase retries.
- When GenDownload is used for normal video analysis, remote format probing is
  background-only, capped by its own inspection budget. Final dimensions and
  audio/video integrity are verified against the downloaded file before delivery.
