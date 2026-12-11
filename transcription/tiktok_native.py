#!/usr/bin/env python3
"""Extract native captions from one public TikTok video using the pinned upstream project."""
from __future__ import annotations
import json
import sys
from pathlib import Path
from urllib.parse import urlparse
from tiktok_transcript.tiktok import TikTokError, extract_caption_url, extract_metadata, fetch_video_item, fetch_vtt
from tiktok_transcript.vtt import vtt_to_text

def main() -> int:
    if len(sys.argv) != 3:
        return 2
    source_url, output_path = sys.argv[1], Path(sys.argv[2])
    parsed = urlparse(source_url)
    host = (parsed.hostname or '').lower()
    if parsed.scheme != 'https' or not (host == 'tiktok.com' or host.endswith('.tiktok.com')):
        return 2
    result = {'transcript': None, 'transcript_lang': None}
    try:
        item = fetch_video_item(source_url)
        caption = extract_caption_url(item)
        if caption:
            caption_url, language = caption
            vtt = fetch_vtt(caption_url)
            if len(vtt.encode('utf-8')) > 8 * 1024 * 1024:
                raise TikTokError('Caption file exceeds configured size limit')
            transcript = vtt_to_text(vtt).strip()
            if transcript:
                result = {'transcript': transcript, 'transcript_lang': language or None}
    except Exception as exc:
        # Keep signed caption URLs, cookies, and response bodies out of logs.
        print(type(exc).__name__, file=sys.stderr)
        return 1
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
