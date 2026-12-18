""""Smoke tests for the bundled XVideos creator extractor and yt-dlp plugin loader."""
from yt_dlp.globals import plugin_dirs

# Exercise the same discovery lifecycle as yt-dlp's CLI. Importing the
# extractor package registers its PluginSpec; load_all_plugins() must then be
# called explicitly before gen_extractor_classes() can see custom extractors.
plugin_dirs.value = ["default"]

from yt_dlp.extractor import gen_extractor_classes
from yt_dlp.extractor.xvideos import XVideosIE
from yt_dlp.plugins import load_all_plugins

load_all_plugins()
loaded_extractors = gen_extractor_classes()
creator_classes = [
    extractor for extractor in loaded_extractors
    if getattr(extractor, "IE_NAME", "") == "xvideos:creator"
]
assert len(creator_classes) == 1, (
    "yt-dlp did not register the XVideos creator plugin; "
    f"plugin_dirs={plugin_dirs.value!r}"
)
XVideosCreatorIE = creator_classes[0]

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

print("XVideos creator plugin discovery, routing and flat-entry contract passed.")
