"""Smoke tests for the bundled XVideos creator extractor."""
import sys

sys.path.insert(0, "/usr/local/bin/yt-dlp-plugins/creator-profiles")

from yt_dlp.extractor.xvideos import XVideosIE
from yt_dlp_plugins.extractor.creator_profiles import XVideosCreatorIE


creator_urls = (
    "https://www.xvideos.com/samplecreator",
    "https://www.xvideos.com/channels/samplecreator",
    "https://www.xvideos.com/profiles/samplecreator",
    "https://www.xvideos.com/models/samplecreator",
)
for url in creator_urls:
    assert XVideosCreatorIE.suitable(url), f"creator URL not matched: {url}"

video_url = "https://www.xvideos.com/video.123456"
assert not XVideosCreatorIE.suitable(video_url), "creator plugin must not shadow video URLs"
assert XVideosIE.suitable(video_url), "upstream video extractor must still match video URLs"

# The playlist entries must expose the exact flat fields consumed by
# server.js normalizeCreatorEntry: id, url, title, duration and thumbnail.
extractor = XVideosCreatorIE(None)
entries = list(extractor._entries("channels", "samplecreator", {
    "nb_videos": 1,
    "nb_per_page": 36,
    "videos": [{
        "eid": "987654321",
        "tf": "Sample creator video",
        "d": "01:23",
        "il": "https://img.example/thumb.jpg",
    }],
}))
assert len(entries) == 1
entry = entries[0]
assert entry.get("id") == "987654321"
assert entry.get("url") == "https://www.xvideos.com/video.987654321"
assert entry.get("title") == "Sample creator video"
assert entry.get("duration") == 83
assert entry.get("thumbnail") == "https://img.example/thumb.jpg"

print("XVideos creator plugin routing and normalized flat-entry contract passed.")
