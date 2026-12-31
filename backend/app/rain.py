"""Chance of rain during a race: forecast when it is close enough, otherwise history for the date."""
import datetime as dt
import logging
import time

import httpx

from .config import USER_AGENT
from .store import blob, race_start

log = logging.getLogger("rain")
_cache = {}


def chance(race):
    """{'chance': 0..1, 'source': 'forecast' | 'history' | 'none'} for a seasons.json race."""
    start = race_start(race)
    key = (race["date"], race["circuitId"])
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < 3600:
        return hit[1]
    clim = blob("weather.json").get("climate", {}).get(f"{race['date'][:4]}-{race['round']}")
    out = {"chance": clim if clim is not None else 0.12, "source": "history" if clim is not None else "none"}
    if start - dt.datetime.now(dt.timezone.utc) < dt.timedelta(days=15):
        from .store import q
        c = q("select latitude, longitude from circuit where id=?", race["circuitId"])[0]
        try:
            r = httpx.get("https://api.open-meteo.com/v1/forecast", timeout=10, headers={"User-Agent": USER_AGENT}, params={
                "latitude": c["latitude"], "longitude": c["longitude"], "timezone": "UTC", "forecast_days": 16,
                "past_days": 1, "hourly": "precipitation_probability"})
            r.raise_for_status()
            h = r.json()["hourly"]
            want = {(start + dt.timedelta(hours=k)).strftime("%Y-%m-%dT%H:00") for k in (0, 1, 2)}
            v = [p for t, p in zip(h["time"], h["precipitation_probability"]) if t in want and p is not None]
            if v:
                out = {"chance": max(v) / 100, "source": "forecast"}
        except httpx.HTTPError as e:
            log.warning("forecast unavailable: %r", e)
    _cache[key] = (time.time(), out)
    return out
