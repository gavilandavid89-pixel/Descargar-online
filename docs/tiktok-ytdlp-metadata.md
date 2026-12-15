# TikTok: yt-dlp metadata inventory and format priority

## Scope

This document records the data contract observed in yt-dlp's TikTok extractor and how MediaGrab consumes it. The raw provider snapshot is diagnostic only: it does not expose stream URLs, cookies, headers, signed tokens, or credentials to the browser or logs.

## What yt-dlp returns

The top-level JSON can contain identifiers, title and description, duration and timestamp, view/like/share/comment/save counts, uploader and channel identity, music/track metadata, thumbnails, subtitles, availability, and a `formats` array. Exact keys vary by extraction path, post type, access state, and yt-dlp version. The runtime snapshot records the actual keys and values returned for each extraction rather than assuming every field exists.

## Format fields to inspect

| Field | Meaning / use |
|---|---|
| `format_id` | Provider's format identifier; required to request that exact variant. |
| `url` | Signed media URL; backend-only and redacted from diagnostics. |
| `width`, `height` | Physical video dimensions. |
| `fps` | Frame rate. |
| `quality` | Extractor quality rank derived from the URL key. |
| `vcodec`, `acodec` | Video and audio codecs. |
| `tbr`, `vbr`, `abr` | Total, video, and audio bitrate in kbps when supplied. |
| `filesize`, `filesize_approx` | Exact or approximate byte size. |
| `ext` | Container/extension. |
| `format_note` | Notes such as direct, playback, watermarked, or unplayable. |
| `preference`, `source_preference` | Extractor/source preferences, when supplied. |
| `protocol` | Delivery protocol. |
| `dynamic_range` | HDR/dynamic-range metadata when available. |
| `audio_channels`, `asr`, `bits_per_sample` | Audio properties when available. |
| `http_headers`, `cookies`, `fragments`, URL fields | Transport details; sensitive values are redacted. |

Other fields may appear as yt-dlp evolves. The diagnostic snapshot is schema-dynamic and captures every returned key/value within safe limits.

## TikTok-specific extraction paths

- App/API data: yt-dlp can build formats from `play_addr`, `download_addr`, `play_addr_h264`, `play_addr_bytevc1`, and each `bit_rate[].play_addr`. It reads URL key, URL list, declared size, dimensions, codec, bitrate, and FPS where present.
- Web data: it reads `video.width`, `video.height`, and `video.bitrateInfo[].PlayAddr`. The URL key encodes codec, a resolution token, and bitrate. For portrait video yt-dlp interprets that token as width; for landscape/square it interprets it as height. The 540p token is normalized to 576 before calculating dimensions. The web path can also expose a direct `playAddr` and a watermarked `downloadAddr`.

These are yt-dlp extraction rules, not a claim that TikTok officially documents its playback ranking this way.

## Priority and order

yt-dlp's final `formats` list is sorted from lower to higher preference; the best-ranked choice is at the end. The exact sort fields depend on which TikTok extraction path succeeded:

- App/API path: the extractor explicitly sets `_format_sort_fields = ('quality', 'codec', 'size', 'br')`.
- Web path: `_parse_aweme_video_web` does not override the general yt-dlp sort order. The documented default is `lang, quality, res, fps, hdr, vcodec, channels, acodec, size, br, asr, proto, ext, hasaud, source, id` (with `hasvid` and `ie_pref` always taking precedence).

MediaGrab preserves the provider index during normalization and displays TikTok choices in descending provider index, so the highest yt-dlp-ranked choice appears first regardless of which extraction path ran. It does not re-rank yt-dlp TikTok formats by resolution, area, bitrate, FPS, or file size after extraction.

Other platforms keep their existing UI sorting.

## MediaGrab's own TikTok web fallback

The fallback previously treated `GearName` as physical height even for portrait media, ignored `PlayAddr.UrlKey` and `DataSize`, collapsed all variants with identical dimensions, and sorted only by physical height, width, and bitrate.

It now reads URL key metadata, applies the same portrait/landscape resolution-token interpretation as yt-dlp, handles the 540p-to-576 special case, and preserves distinct media URLs. Because it reads the web payload, its best-first fallback ranking uses the available web-default sort dimensions in order: `quality`, smallest-dimension `res`, `fps`, `vcodec`, exact `size`, and `br`. Some default sort fields (HDR, audio channels, audio codec, protocol, etc.) are absent from this fallback's input and therefore cannot be reproduced. This is a compatibility approximation, not yt-dlp's actual output.

## Runtime diagnostics and safety

Every successful yt-dlp extraction emits a `[yt-dlp provider snapshot]` structured log record with all top-level keys and sanitized metadata, raw format count, each format's provider index and sanitized fields, and the count of omitted formats if the response exceeds the cap.

URLs, URI values, cookies, headers, authorization data, tokens, signatures, secrets, passwords, file paths, and filenames are redacted. Nested arrays/objects and strings have safety limits to avoid unbounded logs. This diagnostic snapshot is not part of the public API response.
