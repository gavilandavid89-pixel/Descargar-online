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

print("XVideos creator plugin URL routing passed.")
