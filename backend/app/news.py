"""Headlines from public RSS feeds. We show title and summary, and link to the publisher."""
import asyncio
import calendar
import html
import logging
import re
import time

import feedparser
import httpx

from .config import USER_AGENT

log = logging.getLogger("news")
FEEDS = {
    "Formula1.com": "https://www.formula1.com/en/latest/all.xml",
    "Autosport": "https://www.autosport.com/rss/f1/news/",
    "Motorsport.com": "https://www.motorsport.com/rss/f1/news/",
    "BBC Sport": "https://feeds.bbci.co.uk/sport/formula1/rss.xml",
}
_cache = {"at": 0, "items": [], "failed": []}
_lock = asyncio.Lock()


def clean(s, n=260):
    s = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    s = re.sub(r"\s+", " ", s).replace("Keep reading", "").strip()
    return s if len(s) <= n else s[:n].rsplit(" ", 1)[0] + "…"


def parse(source, text):
    out = []
    for e in feedparser.parse(text).entries[:40]:
        link = e.get("link", "")
        if not link.startswith("https://"):
            continue
        media = [m.get("url") for m in e.get("media_thumbnail", []) + e.get("media_content", []) + e.get("enclosures", [])
                 if m.get("url") or m.get("href")]
        img = next((m for m in media if m and m.startswith("https://")), None) or next(
            (m["href"] for m in e.get("enclosures", []) if m.get("href", "").startswith("https://")), None)
        when = e.get("published_parsed") or e.get("updated_parsed")
        out.append({"source": source, "title": clean(e.get("title"), 200), "summary": clean(e.get("summary")),
                    "link": link.split("?utm_")[0], "image": img, "time": calendar.timegm(when) if when else None})
    return out


async def news():
    async with _lock:
        if time.time() - _cache["at"] < 600:
            return _cache
        async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT}, timeout=15, follow_redirects=True) as c:
            got = await asyncio.gather(*(c.get(u) for u in FEEDS.values()), return_exceptions=True)
        items, failed, seen = [], [], set()
        for name, r in zip(FEEDS, got):
            if isinstance(r, Exception) or r.status_code != 200:
                failed.append(name)
                continue
            for i in parse(name, r.content):
                k = re.sub(r"\W+", "", i["title"].lower())
                if k not in seen:
                    seen.add(k)
                    items.append(i)
        items.sort(key=lambda i: i["time"] or 0, reverse=True)
        if items:
            _cache.update(at=time.time(), items=items, failed=failed)
        return _cache
