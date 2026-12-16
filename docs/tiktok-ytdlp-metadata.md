# TikTok: yt-dlp metadata inventory and format priority

## Scope

This document records the data contract observed in yt-dlp's TikTok extractor and how MediaGrab consumes it. The raw provider snapshot is diagnostic only: it does not expose stream URLs, cookies, headers, signed tokens, or credentials to the browser or logs.

## What yt-dlp returns

The top-level JSON can contain identifiers, title and description, duration and timestamp, view/like/share/comment/save counts, uploader and channel identity, music/track metadata, thumbnails, subtitles, availability, and a `formats` array. Exact keys vary by extraction path, post type, access state, and yt-dlp version. The runtime snapshot records every actual top-level key and every format field returned by each extraction, including explicit `null` values. It does not impose a depth, key-count, array-length, string-length, or format-count cap. JSON values are preserved recursively; explicit `null` remains `null` even when its field name is sensitive. Non-null transport URLs, signed URLs, cookies, headers, and credentials are redacted before diagnostics are emitted.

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

Other fields may appear as yt-dlp evolves. The diagnostic snapshot is schema-dynamic and captures every returned key/value, including nulls and nested arrays/objects. `webpage_url_domain` and `webpage_url_basename` remain visible as non-secret identifiers; actual URL values and transport/authentication fields remain redacted.

## What MediaGrab currently reads and what it does not retain

At the top level, MediaGrab currently maps the title, thumbnail, duration, view count, like count, uploader, creator/channel ID, and creator URL into its public analysis response. Other yt-dlp metadata (for example description, timestamp, repost/comment/save counts, channel display name, music track/album/artists, subtitles, availability labels, and extra thumbnail variants) is not currently forwarded by the video analysis response. It is still visible in the sanitized provider snapshot.

For video formats, the normalizer reads `format_id`, `width`, `height`, `fps`, `ext`, `vcodec`, `acodec`, `filesize`, `filesize_approx`, `tbr`, `vbr`, `abr`, `dynamic_range`, `format_note`, and `quality`. It converts these into MediaGrab fields, then the public response keeps only a subset needed by the current interface and download validation.

Fields that may be returned by yt-dlp but are not currently mapped as independent properties in the public video-format object include `format`, `resolution`, `aspect_ratio`, `protocol`, `preference`, `source_preference`, `source`, `format_index`, `container`, and other extractor-specific fields. `format`/`resolution`/`format_note` may still be consulted as fallback evidence when dimensions are absent; that does not mean the original field is retained independently. Audio-only formats have a separate normalizer and can retain audio codec, bitrate, sample rate, bit depth, channel count, and size.

This is why the provider snapshot is deliberately taken **before** normalization: it shows what yt-dlp actually returned, including fields MediaGrab currently ignores or drops. It is a diagnostic view, not a promise that every field should become a user-facing option.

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


### Exact field inventory from the captured TikTok sample

The captured extraction had 65 top-level keys, 8 raw format entries, 25 distinct keys across the format objects, and 38 explicit null values in the complete snapshot:

`id`, `formats`, `subtitles`, `http_headers`, `channel`, `channel_id`, `uploader`, `uploader_id`, `channel_url`, `uploader_url`, `track`, `artists`, `duration`, `title`, `description`, `timestamp`, `view_count`, `like_count`, `repost_count`, `comment_count`, `save_count`, `thumbnails`, `original_url`, `webpage_url`, `webpage_url_basename`, `webpage_url_domain`, `extractor`, `extractor_key`, `playlist`, `playlist_index`, `thumbnail`, `display_id`, `fulltitle`, `duration_string`, `upload_date`, `release_year`, `artist`, `requested_subtitles`, `_has_drm`, `epoch`, `requested_downloads`, `ext`, `vcodec`, `acodec`, `format_id`, `tbr`, `quality`, `format_note`, `preference`, `filesize`, `width`, `height`, `url`, `protocol`, `video_ext`, `audio_ext`, `vbr`, `abr`, `resolution`, `dynamic_range`, `aspect_ratio`, `cookies`, `format`, `_type`, `_version`.

Across the eight raw format objects, the observed field union had 25 keys:

`format_id`, `url`, `ext`, `acodec`, `vcodec`, `protocol`, `audio_ext`, `video_ext`, `vbr`, `abr`, `tbr`, `resolution`, `aspect_ratio`, `filesize_approx`, `http_headers`, `format`, `format_note`, `preference`, `__needs_testing`, `dynamic_range`, `cookies`, `quality`, `filesize`, `width`, `height`.

The sample explicitly contained nulls at top level (`playlist`, `playlist_index`, `release_year`, `requested_subtitles`, `_has_drm`, and flattened format properties) and inside format objects (`abr`, `tbr`, `aspect_ratio`, `filesize_approx`, `vbr`, `resolution`, and `format_note`, depending on the entry). Nested `_version` metadata also contained null Git-head values.
The raw format order and identifiers in that sample were:

| `providerIndex` | `format_id` | Type / dimensions | Interpretation |
|---:|---|---|---|
| 0 | `audio` | Audio-only, MP3 | Kept in the separate audio-format path. |
| 1 | `download` | H.264, no dimensions | Watermarked download entry; `__needs_testing: true`; not advertised as a selectable resolution. |
| 2 | `h264_540p_813062-0` | 576×1024 | Video variant. |
| 3 | `h264_540p_813062-1` | 576×1024 | Distinct provider variant; not collapsed into index 2. |
| 4 | `bytevc1_540p_669974-0` | 576×1024 | H.265/ByteVC1 variant. |
| 5 | `bytevc1_540p_669974-1` | 576×1024 | Distinct provider variant; not collapsed into index 4. |
| 6 | `bytevc1_720p_816394-0` | 720×1280 | H.265/ByteVC1 variant. |
| 7 | `bytevc1_720p_816394-1` | 720×1280 | Highest provider index in this response. |

The provider's `requested_downloads` metadata identified index 7 (`bytevc1_720p_816394-1`) as the requested default download. MediaGrab's new E2E selects the same highest-ranked entry through the UI order and checks that the backend resolves and downloads that exact provider index. These nulls are retained as JSON nulls; they are not converted to zero, empty strings, or omitted by the snapshot builder, including nulls in sensitive URL/header/cookie fields.

The live E2E accepts `TEST_TIKTOK_LANDSCAPE_URL` in addition to `TEST_TIKTOK_URL`, and the manual provider workflow exposes a separate landscape URL input. The same provider-index assertions run for either orientation. A live landscape run is only claimed when that optional URL is actually supplied to the workflow.

## Runtime diagnostics and safety

Every successful yt-dlp extraction emits a `[yt-dlp provider snapshot]` structured log record with all top-level keys and sanitized metadata, raw format count, every raw format in provider order, its exact `providerIndex`, and every field including explicit nulls. No diagnostic truncation limits are applied to format count, object keys, array items, nesting depth, or string length. The E2E provider report also embeds this snapshot so tests can compare the provider response with normalized/API/UI formats.

Actual media URLs, URL values, cookies, headers, authorization data, tokens, signatures, secrets, passwords, local file paths, and filenames are redacted. Public webpage domain/basename identifiers and the opaque TikTok `url_key` descriptor remain visible. This diagnostic snapshot is not part of the public API response.

## Real TikTok extraction audit

The captured public TikTok sample returned 65 top-level keys and 8 raw format entries. The snapshot retained all 65 metadata keys, all 8 formats, nested fields, and explicit null values. The 8 formats included one audio-only entry, one watermarked video entry without a usable height, and six video variants with usable dimensions. The video normalizer exposed provider indices 2 through 7; the audio-only entry is handled separately, and the watermarked entry remains in the raw snapshot but is not advertised as a selectable resolution because yt-dlp did not provide a usable height for it.

The live E2E test now checks that:
- the full snapshot is present and reports zero omitted formats;
- each normalized TikTok video format retains its integer provider index;
- API format order remains ascending by original provider index (the provider's raw order);
- the UI sorter presents those same formats in descending provider index (best provider-ranked format first);
- the E2E download selects the first UI-ranked TikTok option rather than re-ranking by resolution or bitrate;
- the backend's `[download selection]` event carries the original diagnostic ID and selected provider index, and the test confirms it downloaded the exact index chosen by the UI;
- FFprobe confirms that the downloaded file keeps the selected variant's portrait/landscape orientation.

The raw snapshot is the authoritative record of what yt-dlp returned. The normalized list is intentionally a subset of selectable video variants, not a replacement for the raw inventory.
