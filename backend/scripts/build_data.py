"""Build the static data the site needs. Safe to re-run.

    python scripts/build_data.py            # everything
    python scripts/build_data.py f1db       # only the results database
    python scripts/build_data.py season     # upcoming calendar + line-ups
    python scripts/build_data.py tracks     # circuit outlines
    python scripts/build_data.py photos     # Wikimedia photos + credits
"""
import datetime as dt
import html
import io
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.parse
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import WET_MM, DATA, F1DB_PATH, F1DB_REPO, JOLPICA, USER_AGENT, WIKIMEDIA_CONTACT  # noqa: E402

web = httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=60, follow_redirects=True)


def save(name, obj):
    (DATA / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"  wrote {name}: {len(obj)} entries")


def rows(sql, *args):
    con = sqlite3.connect(F1DB_PATH)
    con.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in con.execute(sql, args)]
    finally:
        con.close()


def slug(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z]+", " ", s).strip()


# ------------------------------------------------------------------ F1DB
def latest_tag():
    """Read from the redirect, since shared hosts run out of anonymous GitHub API calls."""
    r = web.get("https://github.com/f1db/f1db/releases/latest", follow_redirects=False)
    return r.headers["location"].rsplit("/", 1)[1]


def build_f1db():
    tag = latest_tag()
    blob = web.get(f"https://github.com/f1db/f1db/releases/download/{tag}/f1db-sqlite.zip").raise_for_status().content
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        data = z.read(next(n for n in z.namelist() if n.endswith(".db")))
    tmp = F1DB_PATH.with_suffix(".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, F1DB_PATH)
    print(f"  F1DB {tag} ({len(data) / 1e6:.0f} MB)")


def refresh_if_new():
    """Used by the server. Rebuilds results and calendar when F1DB has a new release."""
    mark = DATA / "cache" / "f1db_versions.json"
    now = {"db": latest_tag(),
           "season": newest_ref()}
    old = json.loads(mark.read_text()) if mark.exists() else {}
    if F1DB_PATH.exists() and now == old:
        return False
    if not F1DB_PATH.exists() or now["db"] != old.get("db"):
        build_f1db()
    if now["season"] != old.get("season"):
        build_season()
    mark.write_text(json.dumps(now))
    return True


# ------------------------------------------------------------------ calendar + line-ups
def newest_ref():
    v = web.get("https://data.jsdelivr.com/v1/packages/gh/f1db/f1db").raise_for_status().json()
    return v["versions"][0]["version"]


def build_season():
    ref = newest_ref()
    base = f"{F1DB_REPO}@v{ref}/src/data/seasons"
    tree = web.get(f"https://api.github.com/repos/f1db/f1db/git/trees/v{ref}?recursive=1").raise_for_status().json()
    paths = [t["path"] for t in tree["tree"]]
    out = {}
    this = dt.date.today().year
    for year in (this, this + 1):
        races = sorted(p for p in paths if re.fullmatch(rf"src/data/seasons/{year}/races/[^/]+/race\.yml", p))
        if not races:
            continue
        with ThreadPoolExecutor(6) as ex:
            texts = list(ex.map(lambda p: web.get(f"{F1DB_REPO}@v{ref}/{p}").raise_for_status().text, races))
        # BaseLoader keeps dates and times as the strings F1DB wrote ("15:00", not 900).
        cal = [yaml.load(t, yaml.BaseLoader) for t in texts]
        ent = yaml.load(web.get(f"{base}/{year}/entrants.yml").raise_for_status().text, yaml.BaseLoader)
        lineup = [
            {"driver": d["driverId"], "constructor": e["constructorId"], "rounds": d.get("rounds") or ""}
            for e in ent for d in e.get("drivers") or [] if d.get("testDriver") != "true"
        ]
        out[str(year)] = {"races": cal, "lineup": lineup}
        print(f"  {year}: {len(cal)} races, {len(lineup)} race seats")
    save("seasons.json", out)


# ------------------------------------------------------------------ outlines
def build_tracks():
    ref = newest_ref()
    # The layout each circuit most recently raced on, plus layouts of upcoming races.
    latest = {r["circuit_id"]: r["circuit_layout_id"]
              for r in rows("select circuit_id, circuit_layout_id from race order by date")}
    sp = DATA / "seasons.json"
    if sp.exists():
        for s in json.loads(sp.read_text(encoding="utf-8")).values():
            latest.update({r["circuitId"]: r["circuitLayoutId"] for r in s["races"]})

    def one(item):
        cid, layout = item
        r = web.get(f"{F1DB_REPO}@v{ref}/src/assets/circuits/white/{layout}.svg")
        if r.status_code != 200:
            return cid, None
        d = re.findall(r'\sd="([^"]+)"', r.text)
        return cid, {"layout": layout, "path": max(d, key=len)} if d else None

    with ThreadPoolExecutor(6) as ex:
        got = dict(ex.map(one, latest.items()))
    missing = [k for k, v in got.items() if not v]
    if missing:
        print("  no outline for:", missing)
    save("tracks.json", {k: v for k, v in got.items() if v})


# ------------------------------------------------------------------ photos
class Wikimedia:
    """One request at a time, identified, honouring Retry-After (w.wiki/4wJS)."""

    def __init__(self):
        if not WIKIMEDIA_CONTACT:
            raise SystemExit("Set WIKIMEDIA_CONTACT in backend/.env first (see .env.example).")
        self.c = httpx.Client(timeout=30, headers={
            "User-Agent": f"ProjectF1Bot/0.1 ({WIKIMEDIA_CONTACT}) httpx/{httpx.__version__}",
            "Accept-Encoding": "gzip"})

    def query(self, host, **params):
        for n in range(8):
            r = self.c.post(f"https://{host}/w/api.php", data={"format": "json", "formatversion": 2, **params})
            if r.status_code == 429:
                time.sleep(min(30, int(r.headers.get("retry-after") or 5)))
                continue
            r.raise_for_status()
            d = r.json()
            code = d.get("error", {}).get("code", "")
            if "too-busy" in code or code in ("ratelimited", "maxlag", "readonly"):
                time.sleep(min(60, 5 * (n + 1)))  # an answer of "busy" is not an answer of "none"
                continue
            time.sleep(0.3)
            return d
        raise SystemExit("Wikimedia is rate-limiting us; try again later.")


def chunks(xs, n=50):
    xs = list(xs)
    return (xs[i:i + n] for i in range(0, len(xs), n))


def title_of(url):
    return urllib.parse.unquote(url.split("/wiki/")[1].split("#")[0]).replace("_", " ")


def match_drivers():
    """F1DB id -> Jolpica/FastF1 record. Date of birth first, then name."""
    erg = []
    for off in range(0, 2000, 100):
        page = web.get(f"{JOLPICA}/drivers.json", params={"limit": 100, "offset": off}).raise_for_status().json()["MRData"]
        erg += page["DriverTable"]["Drivers"]
        if off + 100 >= int(page["total"]):
            break
    by_dob, by_name = {}, {}
    for e in erg:
        by_dob.setdefault(e.get("dateOfBirth"), []).append(e)
        by_name[slug(e["givenName"] + " " + e["familyName"])] = e
    out = {}
    for d in rows("select id,name,last_name,date_of_birth from driver"):
        last = slug(d["last_name"])
        hit = next((e for e in by_dob.get(d["date_of_birth"], [])
                    if slug(e["familyName"]) in last or last in slug(e["familyName"])
                    or slug(d["name"]) == slug(e["givenName"] + " " + e["familyName"])), None)
        hit = hit or by_name.get(slug(d["name"]))
        if hit:
            out[d["id"]] = hit
    return out


def match_circuits():
    erg = web.get(f"{JOLPICA}/circuits.json", params={"limit": 100}).raise_for_status().json()["MRData"]["CircuitTable"]["Circuits"]
    pairs = sorted(
        ((float(e["Location"]["lat"]) - c["latitude"]) ** 2 + (float(e["Location"]["long"]) - c["longitude"]) ** 2, c["id"], i)
        for c in rows("select id,latitude,longitude from circuit") for i, e in enumerate(erg))
    out, used = {}, set()
    for dist, cid, i in pairs:
        if dist < 0.2 and cid not in out and i not in used:
            out[cid] = erg[i]
            used.add(i)
    return out


PHOTO = (".jpg", ".jpeg")
NOT_PHOTO = re.compile(r"\b(map|logo|layout|diagram|plan|track[ _]?map|flag|poster|programme|ticket|signature)\b", re.I)


# Chosen by hand where Wikidata has only a map.
PICKS = {
    ("circuit", "jeddah"): "Jeddah Corniche Circuit viewed from above.png",
    ("circuit", "caesars-palace"): "Caesars Palace Grand Prix circuit aerial photo 1983-06-19.jpg",
    ("circuit", "madring"): "Circuito MADRING Sur.jpg",
}


def build_photos():
    wm = Wikimedia()
    drivers, circuits = match_drivers(), match_circuits()
    print(f"  matched {len(drivers)} drivers, {len(circuits)} circuits to Jolpica ids")
    save("ids.json", {"drivers": {k: v["driverId"] for k, v in drivers.items()},
                      "circuits": {k: v["circuitId"] for k, v in circuits.items()}})

    titles = {("driver", k): title_of(v["url"]) for k, v in drivers.items() if "/wiki/" in v.get("url", "")}
    titles |= {("circuit", k): title_of(v["url"]) for k, v in circuits.items() if "/wiki/" in v.get("url", "")}
    pages = {}
    for part in chunks(sorted(set(titles.values()))):
        q = wm.query("en.wikipedia.org", action="query", redirects=1, prop="pageimages|pageprops",
                     piprop="name", pilimit=50, ppprop="wikibase_item", titles="|".join(part))["query"]
        ren = {x["from"]: x["to"] for k in ("normalized", "redirects") for x in q.get(k, [])}
        found = {p["title"]: p for p in q["pages"]}
        for t in part:
            a = t
            for _ in range(3):
                a = ren.get(a, a)
            pages[t] = found.get(a, {})

    qid = {k: pages[t].get("pageprops", {}).get("wikibase_item") for k, t in titles.items()}
    claims = {}
    for part in chunks(sorted({q for q in qid.values() if q})):
        claims.update(wm.query("www.wikidata.org", action="wbgetentities", props="claims", ids="|".join(part))["entities"])

    def claim(key, prop):
        c = claims.get(qid.get(key) or "", {}).get("claims", {}).get(prop, [])
        return [x["mainsnak"]["datavalue"]["value"] for x in c if "datavalue" in x["mainsnak"]]

    is_photo = lambda f: f and f.lower().endswith(PHOTO) and not NOT_PHOTO.search(f)
    chosen, gaps = {}, []
    for key, t in titles.items():
        lead = (pages[t].get("pageimage") or "").replace("_", " ")
        p18 = claim(key, "P18")
        # Articles on circuits lead with a track map, so prefer Wikidata's photo there.
        order = p18 + [lead] if key[0] == "circuit" else [lead] + p18
        pick = next((f for f in order if is_photo(f)), None)
        if pick:
            chosen[key] = pick
        elif key[0] == "circuit" and claim(key, "P373"):
            gaps.append((key, claim(key, "P373")[0]))
    for key, cat in gaps:
        q = wm.query("commons.wikimedia.org", action="query", list="categorymembers", cmtype="file",
                     cmlimit=50, cmtitle=f"Category:{cat}")
        files = [m["title"][5:] for m in q["query"]["categorymembers"]]
        pick = next((f for f in files if is_photo(f)), None)
        if pick:
            chosen[key] = pick

    chosen.update(PICKS)

    info = {}
    for part in chunks(sorted(set(chosen.values()))):
        q = wm.query("commons.wikimedia.org", action="query", prop="imageinfo", iiprop="url|extmetadata|size",
                     iiurlwidth=960, iiextmetadatafilter="Artist|LicenseShortName|LicenseUrl",
                     titles="|".join("File:" + f for f in part))["query"]
        ren = {x["to"]: x["from"] for x in q.get("normalized", [])}
        for p in q["pages"]:
            if "imageinfo" in p:
                info[ren.get(p["title"], p["title"])[5:]] = p["imageinfo"][0]
    text = lambda s: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()[:120]
    out = {"drivers": {}, "circuits": {}}
    for (kind, k), f in chosen.items():
        i = info.get(f)
        if not i:
            continue  # not on Commons = not freely licensed: skip it
        m = i.get("extmetadata", {})
        out[kind + "s"][k] = {
            "src": i.get("thumburl") or i["url"], "w": i.get("thumbwidth"), "h": i.get("thumbheight"),
            "page": i["descriptionurl"], "author": text(m.get("Artist", {}).get("value")) or "Unknown",
            "license": text(m.get("LicenseShortName", {}).get("value")),
        }
    print(f"  photos: {len(out['drivers'])} drivers, {len(out['circuits'])} circuits")
    print("  circuits without photo:", sorted(set(circuits) - set(out["circuits"])))
    save("photos.json", out)
    from scripts.build_gallery import merge  # hand-picked track galleries and drivers
    merge(Wikimedia())


# ------------------------------------------------------------------ weather
ARCHIVE = "https://archive-api.open-meteo.com/v1/archive"


def hourly_rain(lat, lng, first, last):
    """Hourly rain (mm) from ERA5 reanalysis, as {time: mm}. Paced to stay well inside the free limit."""
    for wait in (20, 60, 61):
        r = web.get(ARCHIVE, params={"latitude": lat, "longitude": lng, "start_date": first, "end_date": last,
                                     "hourly": "precipitation", "timezone": "UTC"})
        time.sleep(0.25)
        if r.status_code == 429:
            time.sleep(wait)
            continue
        r.raise_for_status()
        h = r.json()["hourly"]
        return dict(zip(h["time"], h["precipitation"]))
    raise SystemExit("Open-Meteo is rate-limiting us; run this step again later, it resumes.")


def window(h, day, hour):
    """Rain from an hour before the start to two hours after."""
    t = dt.datetime.fromisoformat(day) + dt.timedelta(hours=hour)
    return round(sum(h.get((t + dt.timedelta(hours=k)).strftime("%Y-%m-%dT%H:00")) or 0 for k in range(-1, 3)), 2)


def build_weather():
    """Rain at every race since 2014, and how often it rains at each upcoming race's date."""
    p = DATA / "weather.json"
    out = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"races": {}, "climate": {}}
    keep = lambda: p.write_text(json.dumps(out, indent=0), encoding="utf-8")
    where = {c["id"]: c for c in rows("select id,latitude,longitude from circuit")}
    day = dt.timedelta(days=1)
    for r in rows("select year,round,date,time,circuit_id from race where year>=2014 and date < date('now','-6 days')"):
        k, d = f"{r['year']}-{r['round']}", dt.date.fromisoformat(r["date"])
        if k not in out["races"]:
            c = where[r["circuit_id"]]
            h = hourly_rain(c["latitude"], c["longitude"], (d - day).isoformat(), (d + day).isoformat())
            out["races"][k] = window(h, r["date"], int((r["time"] or "13:00")[:2]))
            keep()
    this = dt.date.today().year
    for year, s in json.loads((DATA / "seasons.json").read_text(encoding="utf-8")).items():
        for r in s["races"]:
            k, d = f"{year}-{r['round']}", dt.date.fromisoformat(r["date"])
            if k in out["climate"] or d < dt.date.today():
                continue
            c, wet, n = where[r["circuitId"]], 0, 0
            for y in range(this - 9, this):
                m = d.replace(year=y)
                h = hourly_rain(c["latitude"], c["longitude"], (m - 5 * day).isoformat(), (m + 5 * day).isoformat())
                for off in range(-4, 5, 2):
                    wet += window(h, (m + off * day).isoformat(), int(r["time"][:2])) >= WET_MM
                    n += 1
            out["climate"][k] = round((wet + 1) / (n + 10), 3)
            keep()
    n = sum(v >= WET_MM for v in out["races"].values())
    print(f"  {len(out['races'])} races, {n} wet; rain history for {len(out['climate'])} upcoming dates")


def build_model():
    """Fit the prediction model ahead of time, so a small server starts quickly."""
    from app.predictor import predictor
    print("  winner named after qualifying:", [f"{r['year']} {r['after_quali']['winner']:.0%}" for r in predictor.accuracy()])


STEPS = {"f1db": build_f1db, "season": build_season, "tracks": build_tracks, "photos": build_photos, "weather": build_weather, "model": build_model}
if __name__ == "__main__":
    for step in sys.argv[1:] or STEPS:
        print(step)
        STEPS[step]()
