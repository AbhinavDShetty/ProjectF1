"""Read access to F1DB (history) and FastF1 (latest results, upcoming grid)."""
import datetime as dt
import json
import logging
import sqlite3
import time
from functools import lru_cache

from .config import CACHE, DATA, F1DB_PATH

log = logging.getLogger("store")
UTC = dt.timezone.utc


def q(sql, *args):
    con = sqlite3.connect(f"file:{F1DB_PATH}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in con.execute(sql, args)]
    finally:
        con.close()


@lru_cache(maxsize=None)
def blob(name):
    p = DATA / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def seasons():
    return blob("seasons.json")


def race_start(r):
    """F1DB stores dates and times in UTC."""
    t = r.get("time") or "13:00"
    return dt.datetime.fromisoformat(f"{r['date']}T{t[:5]}:00").replace(tzinfo=UTC)


# Teams that changed name but kept the factory and staff.
LINEAGE = {
    "toro-rosso": "racing-bulls", "alphatauri": "racing-bulls", "rb": "racing-bulls",
    "sauber": "audi", "alfa-romeo": "audi", "kick-sauber": "audi",
    "force-india": "aston-martin", "racing-point": "aston-martin",
    "renault": "alpine", "lotus-f1": "alpine",
}


def lineage(cid):
    return LINEAGE.get(cid, cid)


# ---------------------------------------------------------------- FastF1
_ff_ready = False


def _ergast():
    global _ff_ready
    import fastf1
    from fastf1.ergast import Ergast
    if not _ff_ready:
        d = CACHE / "fastf1"
        d.mkdir(parents=True, exist_ok=True)
        fastf1.Cache.enable_cache(str(d))
        _ff_ready = True
    return Ergast(result_type="raw", auto_cast=False, limit=100)


_ff_cache = {}


def fastf1_results(season, kind, ttl=900):
    """All results of a season through FastF1's Ergast interface.

    kind: 'race' | 'qualifying'. Returns {round: [{driver, constructor, pos, ...}]}
    with F1DB ids, or {} if FastF1 cannot reach its source.
    """
    key = (season, kind)
    hit = _ff_cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    ids = {v: k for k, v in blob("ids.json").get("drivers", {}).items()}
    out, offset = {}, 0
    try:
        api = _ergast()
        fn = api.get_race_results if kind == "race" else api.get_qualifying_results
        field = "Results" if kind == "race" else "QualifyingResults"
        while True:
            page = fn(season=season, offset=offset)
            n = 0
            for race in page:
                for r in race.get(field, []):
                    n += 1
                    out.setdefault(int(race["round"]), []).append({
                        "driver": ids.get(r["Driver"]["driverId"], r["Driver"]["driverId"].replace("_", "-")),
                        "constructor": r["Constructor"]["constructorId"].replace("_", "-"),
                        "pos": int(r["position"]) if r.get("positionText", r["position"]).isdigit() else None,
                        "grid": int(r["grid"]) if r.get("grid") else None,
                    })
            offset += 100
            if n < 100:
                break
    except Exception as e:  # network trouble must not take the site down
        log.warning("FastF1 %s %s unavailable: %r", kind, season, e)
        out = hit[1] if hit else {}
        _ff_cache[key] = (time.time() - ttl + 60, out)  # retry in a minute
        return out
    _ff_cache[key] = (time.time(), out)
    return out


def slug_ascii(s):
    import unicodedata
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().replace(" ", "")
