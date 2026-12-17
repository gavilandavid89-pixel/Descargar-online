"""Lightweight creator-page extractors for XVideos and XHamster.

These extractors only enumerate public creator listings. Individual video
metadata, format selection and downloads remain handled by yt-dlp's upstream
single-video extractors. No browser automation or third-party API service is
required.
"""
from __future__ import annotations

import itertools
import re

from yt_dlp.extractor.common import InfoExtractor
from yt_dlp.utils import (
    ExtractorError,
    clean_html,
    extract_attributes,
    int_or_none,
    parse_duration,
    url_or_none,
)

__all__ = ["XVideosCreatorIE", "XHamsterPornstarIE"]


_XV_KINDS = (
    "channels", "profiles", "models", "amateur-channels",
    "model-channels", "pornstar-channels",
)
_XV_KIND_RE = "(?:" + "|".join(re.escape(kind) for kind in _XV_KINDS) + ")"
_XV_RESERVED = (
    "video", "videos", "embedframe", "prof-video-click", "favorite",
    "favorites", "account", "search", "tag", "tags", "best", "new",
    "hits", "top", "porn", "pornstars", "verified", "playlists",
    "quickies", "live", "about", "terms", "dmca", "contact", "upload",
    "login", "signup", "premium", "subscriptions", "notifications",
    "settings", "api", "static", "js", "css", "img", "sitemap", "rss",
    *_XV_KINDS,
)
_XV_RESERVED_RE = "(?:" + "|".join(re.escape(value) for value in _XV_RESERVED) + ")"


class XVideosCreatorIE(InfoExtractor):
    IE_NAME = "xvideos:creator"
    IE_DESC = "XVideos creator/channel/model video listings"
    _VALID_URL = rf"""(?x)
        https?://(?:[^/?#]+\.)?xvideos2?\.(?:com|es)/
        (?!.*\#quickies)
        (?:{_XV_KIND_RE}/)?
        (?!video[.\d])
        (?!{_XV_RESERVED_RE}(?:[/?\#]|$))
        (?P<id>[^/?\#]+)
    """
    _TESTS = [
        {"url": "https://www.xvideos.com/primalfetish", "only_matching": True},
        {"url": "https://www.xvideos.com/channels/primalfetish", "only_matching": True},
        {"url": "https://www.xvideos.com/profiles/primalfetish", "only_matching": True},
        {"url": "https://www.xvideos.com/video.123456", "only_matching": False},
    ]
    _PAGE_SIZE = 36

    def _listing(self, kind, slug, page):
        result = self._download_json(
            f"https://www.xvideos.com/{kind}/{slug}/videos/new/{page}",
            slug, note=f"Downloading creator listing page {page + 1}",
            fatal=False, errnote=False,
        )
        return result if isinstance(result, dict) else None

    def _resolve_listing(self, url, slug):
        match = re.search(rf"/({_XV_KIND_RE})/", url)
        kinds = [match.group(1)] if match else []
        kinds.extend(kind for kind in _XV_KINDS if kind not in kinds)
        for kind in kinds:
            data = self._listing(kind, slug, 0)
            if isinstance(data, dict) and isinstance(data.get("videos"), list):
                return kind, data
        return None, None

    @staticmethod
    def _entry_url(video):
        video_id = video.get("eid") or video.get("id")
        if not video_id:
            return None
        if video.get("eid"):
            return f"https://www.xvideos.com/video.{video_id}"
        return f"https://www.xvideos.com/video{video_id}"

    def _entries(self, kind, slug, first_page):
        seen = set()
        total = int_or_none(first_page.get("nb_videos"))
        page_size = int_or_none(first_page.get("nb_per_page")) or self._PAGE_SIZE
        data = first_page
        for page in itertools.count(0):
            if data is None:
                data = self._listing(kind, slug, page)
            videos = (data or {}).get("videos") or []
            if not videos:
                return
            for video in videos:
                video_url = self._entry_url(video)
                if not video_url:
                    continue
                video_id = str(video.get("eid") or video.get("id"))
                if video_id in seen:
                    continue
                seen.add(video_id)
                yield self.url_result(
                    video_url, ie="XVideos", video_id=video_id,
                    title=clean_html(video.get("tf") or video.get("t")),
                    duration=parse_duration(video.get("d")),
                    thumbnail=url_or_none(video.get("il") or video.get("i")),
                )
            if total is not None and len(seen) >= total:
                return
            if len(videos) < page_size:
                return
            data = None

    def _real_extract(self, url):
        slug = self._match_id(url)
        kind, first_page = self._resolve_listing(url, slug)
        if first_page is None:
            raise ExtractorError(
                f"Could not load the public XVideos creator listing for {slug!r}.",
                expected=True,
            )
        videos = first_page.get("videos") or []
        name = clean_html(videos[0].get("pn")) if videos else None
        thumbnails = []
        profile_html = self._download_webpage(
            f"https://www.xvideos.com/{kind}/{slug}", slug,
            note="Downloading creator profile", fatal=False, errnote=False,
        )
        if profile_html:
            if not name:
                title = self._html_search_regex(
                    r"<title[^>]*>([^<]+)", profile_html, "profile title", default=""
                )
                name = clean_html(re.split(r"\s+-\s+", title)[0]) or None
            avatar = self._search_regex(
                r'<div class="profile-pic">.{0,300}?<img[^>]+src="([^"]+)"',
                profile_html, "creator avatar", default=None, flags=re.S,
            )
            if avatar and "profile_default" not in avatar:
                thumbnails.append({"id": "avatar", "url": avatar})
        return self.playlist_result(
            self._entries(kind, slug, first_page),
            playlist_id=slug,
            playlist_title=name or slug,
            uploader=name or slug,
            thumbnails=thumbnails or None,
        )


try:
    from yt_dlp.extractor.xhamster import XHamsterIE as _XHamsterIE
    _XH_DOMAINS = _XHamsterIE._DOMAINS
except Exception:
    _XH_DOMAINS = r"(?:xhamster\.(?:com|one|desi)|xhms\.pro|xhamster\d+\.(?:com|desi)|xhday\.com|xhvid\.com)"

_XH_VIDEO_RE = rf"https?://(?:[^/?#]+\.)?{_XH_DOMAINS}/videos/(?P<slug>[^/?#]*?)-(?P<id>[\dA-Za-z]+)/?$"


class XHamsterPornstarIE(InfoExtractor):
    IE_NAME = "xhamster:pornstar"
    IE_DESC = "XHamster pornstar video listings"
    _VALID_URL = rf"https?://(?:[^/?#]+\.)?{_XH_DOMAINS}/pornstars/(?P<id>[^/?#&]+)(?:/\d+)?/?$"
    _TESTS = [
        {"url": "https://xhamster.com/pornstars/polly-yangs", "only_matching": True},
        {"url": "https://xhamster.com/pornstars/polly-yangs/2", "only_matching": True},
    ]

    def _entries(self, base, slug):
        seen = set()
        for page in itertools.count(1):
            page_url = f"{base}/pornstars/{slug}" + (f"/{page}" if page > 1 else "")
            html = self._download_webpage(
                page_url, slug, note=f"Downloading creator page {page}",
                fatal=False, errnote=False,
            )
            if not html:
                return
            added = 0
            for block in re.findall(r"<a\b[^>]*>.*?</a>", html, re.S | re.I):
                opening = re.match(r"<a\b[^>]*>", block, re.I)
                if not opening:
                    continue
                attrs = extract_attributes(opening.group(0))
                video_url = url_or_none(attrs.get("href"))
                match = re.match(_XH_VIDEO_RE, video_url) if video_url else None
                if not match:
                    continue
                video_id = match.group("id")
                if video_id in seen:
                    continue
                seen.add(video_id)
                added += 1
                image = self._search_regex(
                    r"<img[^>]+(?:src|data-src)=[\"']([^\"']+)",
                    block, "video thumbnail", default=None,
                )
                yield self.url_result(
                    video_url, ie="XHamster", video_id=video_id,
                    title=clean_html(attrs.get("aria-label") or attrs.get("title")),
                    thumbnail=url_or_none(image),
                )
            if not added:
                return

    def _real_extract(self, url):
        slug = self._match_id(url)
        base = self._search_regex(r"^(https?://[^/?#]+)", url, "site base")
        html = self._download_webpage(
            f"{base}/pornstars/{slug}", slug,
            note="Downloading creator profile", fatal=False, errnote=False,
        )
        title = self._html_search_regex(
            r"<title[^>]*>([^<]+)", html or "", "profile title", default=""
        )
        name = clean_html(
            self._search_regex(
                r"^(.*?)\s+(?:Porn Videos|Nude|Naked)", title, "creator name",
                default=re.split(r"\s+[|:]\s+", title)[0],
            )
        ) or slug.replace("-", " ").title()
        return self.playlist_result(
            self._entries(base, slug),
            playlist_id=slug,
            playlist_title=name,
            uploader=name,
        )
