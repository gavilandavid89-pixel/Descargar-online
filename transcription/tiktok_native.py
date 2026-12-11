#!/usr/bin/env python3
"""Extract public TikTok captions or creator/video metadata using the pinned upstream project."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from urllib.parse import urlparse

from tiktok_transcript.tiktok import (
    TikTokError,
    extract_caption_url,
    extract_metadata,
    fetch_video_item,
    fetch_vtt,
)
from tiktok_transcript.vtt import vtt_to_text


def valid_tiktok_video_url(source_url: str) -> bool:
    parsed = urlparse(source_url)
    host = (parsed.hostname or "").lower()
    return (
        parsed.scheme == "https"
        and (host == "tiktok.com" or host.endswith(".tiktok.com"))
        and "/@" in parsed.path
        and "/video/" in parsed.path
    )


def main() -> int:
    args = sys.argv[1:]
    metadata_mode = bool(args and args[0] == "--metadata")
    if metadata_mode:
        args = args[1:]
    if len(args) != 2:
        return 2

    source_url, output_name = args
    if not valid_tiktok_video_url(source_url):
        return 2

    output_path = Path(output_name)
    try:
        item = fetch_video_item(source_url)
        if metadata_mode:
            result = extract_metadata(item)
            author = item.get("author") or {}
            result["author"]["avatar_url"] = (
                author.get("avatarLarger")
                or author.get("avatarMedium")
                or author.get("avatarThumb")
            )
            # Do not expose signed media download URLs in profile metadata.
            result.get("video", {}).pop("download_url", None)
        else:
            result = {"transcript": None, "transcript_lang": None}
            caption = extract_caption_url(item)
            if caption:
                caption_url, language = caption
                vtt = fetch_vtt(caption_url)
                if len(vtt.encode("utf-8")) > 8 * 1024 * 1024:
                    raise TikTokError("Caption file exceeds configured size limit")
                transcript = vtt_to_text(vtt).strip()
                if transcript:
                    result = {
                        "transcript": transcript,
                        "transcript_lang": language or None,
                    }
    except Exception as exc:
        # Never log signed caption URLs, cookies, or response bodies.
        print(type(exc).__name__, file=sys.stderr)
        return 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
