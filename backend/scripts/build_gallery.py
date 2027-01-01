"""Photos the main photo step misses: drivers without one, and a set of recent race photos for each circuit.

Everything comes from Wikimedia Commons with its author and licence. "drivers", "circuits" and "views" collect
candidates in data/cache/photos_more.json; a person then picks, in photo_picks.json; "merge" adds the picks to photos.json.
"""
import json
import re
import sys
import html
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts.build_data import DATA, NOT_PHOTO, Wikimedia, chunks, match_drivers, rows, slug, title_of  # noqa: E402

FILE = DATA / "cache" / "photos_more.json"
EXTRA = {"lusail": ["Losail International Circuit"], "jeddah": ["Jeddah Street Circuit"], "madring": ["Madring"], "portimao": ["Autódromo Internacional do Algarve"], "baku": ["Baku City Circuit"], "miami": ["Miami International Autodrome"], "montreal": ["Circuit Gilles-Villeneuve"]}
ALIAS = {"Mexican Grand Prix": "Mexico City Grand Prix"}
BAD = re.compile(r"\b(map|logo|layout|diagram|plan|track[ _]?map|flag|poster|programme|ticket|signature|autograph|grave|tomb|helmet|statue|bust|plaque|memorial|museum|stamp|coat of arms|car|chassis|"
                 r"scheme|model|book|cover|tweet|helm|autogramm|graf|denkmal|stele|street|straße|rue|via)\b", re.I)
text = lambda s: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()[:120]


def details(wm, files, width):
    out = {}
    for part in chunks(files, 40):
        q = wm.query("commons.wikimedia.org", action="query", prop="imageinfo", iiprop="url|extmetadata|size", iiurlwidth=width,
                     iiextmetadatafilter="Artist|LicenseShortName|DateTimeOriginal|ImageDescription", titles="|".join("File:" + f for f in part))["query"]
        ren = {x["to"]: x["from"] for x in q.get("normalized", [])}
        for p in q["pages"]:
            if "imageinfo" in p:
                i = p["imageinfo"][0]
                m = i.get("extmetadata", {})
                g = lambda k: text(m.get(k, {}).get("value") if isinstance(m.get(k), dict) else "")
                out[ren.get(p["title"], p["title"])[5:]] = {
                    "src": i.get("thumburl") or i["url"], "w": i.get("thumbwidth"), "h": i.get("thumbheight"), "full": i["width"],
                    "page": i["descriptionurl"], "author": g("Artist") or "Unknown", "license": g("LicenseShortName"),
                    "date": g("DateTimeOriginal")[:10], "about": g("ImageDescription")}
    return out


WIKIS = ("en", "it", "fr", "de", "es", "pt", "nl", "ca", "sv", "fi", "ja", "da", "pl", "cs", "no")


def drivers(wm, more):
    """Only pictures tied to the person: their Wikidata portrait, or a file from their own article
    or Commons category whose name carries their surname."""
    have = json.loads((DATA / "photos.json").read_text("utf-8"))["drivers"]
    todo = {d["id"]: d for d in rows("select id, name, last_name from driver where total_race_starts > 0") if d["id"] not in have}
    page = {k: title_of(v["url"]) for k, v in match_drivers().items() if k in todo and v.get("url")}
    print("drivers to find:", len(todo), "with an article:", len(page), flush=True)
    named = lambda f, d: any(w in slug(f) for w in [slug(d["last_name"])]) and f.lower().endswith((".jpg", ".jpeg", ".png")) and not BAD.search(re.sub(r"[_.]", " ", f))
    item, found = {}, {k: [] for k in todo}
    for part in chunks(sorted(set(page.values())), 50):
        q = wm.query("en.wikipedia.org", action="query", prop="pageprops", ppprop="wikibase_item", redirects=1, titles="|".join(part))["query"]
        to = {x["from"]: x["to"] for k in ("normalized", "redirects") for x in q.get(k, [])}
        ids = {x["title"]: x.get("pageprops", {}).get("wikibase_item") for x in q["pages"]}
        for t in part:
            u = to.get(t, t)
            item[t] = ids.get(to.get(u, u))
    ents = {}
    for part in chunks(sorted({i for i in item.values() if i}), 50):
        ents.update(wm.query("www.wikidata.org", action="wbgetentities", props="claims|sitelinks", ids="|".join(part))["entities"])
    val = lambda e, p: [x["mainsnak"]["datavalue"]["value"] for x in e.get("claims", {}).get(p, []) if "datavalue" in x["mainsnak"]]
    ent = {k: ents.get(item.get(page.get(k)), {}) for k in todo}
    for k, e in ent.items():
        found[k] += val(e, "P18")[:1]
    # Commons categories, by Wikidata or by plain name.
    for k, d in todo.items():
        for cat in dict.fromkeys(val(ent[k], "P373") + [d["name"], f"{d['name']} (racing driver)"]):
            if found[k]:
                break
            r = wm.query("commons.wikimedia.org", action="query", list="categorymembers", cmtype="file", cmlimit=100, cmtitle=f"Category:{cat}")
            found[k] += [f for f in (m["title"][5:] for m in r.get("query", {}).get("categorymembers", [])) if named(f, d)][:1]
    print("after categories:", sum(map(bool, found.values())), flush=True)
    # Pictures inside the driver's articles.
    for w in WIKIS:
        left = {ent[k]["sitelinks"][w + "wiki"]["title"]: k for k in todo if not found[k] and w + "wiki" in ent[k].get("sitelinks", {})}
        for part in chunks(sorted(left), 25):
            more_q = {}
            while True:
                r = wm.query(f"{w}.wikipedia.org", action="query", prop="images", imlimit=500, titles="|".join(part), **more_q)
                for x in r.get("query", {}).get("pages", []):
                    k = left.get(x["title"])
                    if k and not found[k]:
                        found[k] += [f for f in (i["title"].split(":", 1)[1] for i in x.get("images", [])) if named(f, todo[k])][:1]
                if "continue" not in r:
                    break
                more_q = r["continue"]
        print("after", w, sum(map(bool, found.values())), flush=True)
    info = details(wm, sorted({f[0] for f in found.values() if f}), 960)
    more["drivers"] = {k: {**info[f[0]], "file": f[0]} for k, f in found.items() if f and f[0] in info and info[f[0]]["license"]}
    FILE.write_text(json.dumps(more, ensure_ascii=False), "utf-8")
    print("done:", len(more["drivers"]), "of", len(todo), flush=True)


def circuits(wm, more, only):
    """Candidates for each circuit: files of its latest Grands Prix, then of the circuit itself."""
    for c in rows("select id, name, full_name from circuit"):
        if (only and c["id"] not in only) or c["id"] in more["circuits"]:
            continue
        races = rows("select r.year, g.full_name name from race r join grand_prix g on g.id = r.grand_prix_id where r.circuit_id = ? and r.date < date('now') order by r.year desc", c["id"])
        files = {}
        def walk(cats, year, deep):
            for _ in range(deep + 1):
                subs = []
                for cat in cats[:25]:
                    m = wm.query("commons.wikimedia.org", action="query", list="categorymembers", cmtype="file|subcat", cmlimit=200, cmtitle=cat)
                    t = [x["title"] for x in m.get("query", {}).get("categorymembers", [])]
                    for x in t:
                        if x.startswith("File:"):
                            files.setdefault(x[5:], year)
                    subs += [x for x in t if x.startswith("Category:") and not re.search(r"logo|map|people|driver|trophy|safety car|press|helmet", x, re.I)]
                cats = subs

        for r in races[:7]:
            if len(files) < 150:
                walk([f"Category:{r['year']} {ALIAS.get(r['name'], r['name'])}"], r["year"], 2)
        if len(files) < 60:
            walk([f"Category:{c['full_name']}"] + [f"Category:{x}" for x in EXTRA.get(c["id"], [])], 0, 1)
        names = [f for f in files if f.lower().endswith((".jpg", ".jpeg")) and not NOT_PHOTO.search(f)]
        info = details(wm, names[:240], 1280)
        good = [{**i, "file": f, "year": files[f]} for f, i in info.items() if i["full"] >= 1600 and i["w"] and 1.25 < i["w"] / i["h"] < 2.6]
        more["circuits"][c["id"]] = sorted(good, key=lambda i: -i["year"])[:60]
        FILE.write_text(json.dumps(more, ensure_ascii=False), "utf-8")
        print(c["id"], len(names), "files,", len(good), "usable", flush=True)


VIEWS = {
    "melbourne": ["Albert Park Circuit", "Melbourne Grand Prix Circuit"], "shanghai": ["Shanghai International Circuit"], "suzuka": ["Suzuka Circuit", "Suzuka International Racing Course"],
    "bahrain": ["Bahrain International Circuit"], "jeddah": ["Jeddah Corniche Circuit", "Jeddah Street Circuit"], "miami": ["Miami International Autodrome"], "montreal": ["Circuit Gilles Villeneuve"],
    "monaco": ["Circuit de Monaco"], "catalunya": ["Circuit de Barcelona-Catalunya", "Circuit de Catalunya"], "spielberg": ["Red Bull Ring", "Red-Bull-Ring"], "silverstone": ["Silverstone Circuit"],
    "spa-francorchamps": ["Circuit de Spa-Francorchamps"], "hungaroring": ["Hungaroring"], "zandvoort": ["Circuit Zandvoort", "Circuit Park Zandvoort"], "monza": ["Autodromo Nazionale Monza", "Autodromo Nazionale di Monza"],
    "madring": ["Madring", "Circuito de Madring", "MADRING"], "baku": ["Baku City Circuit"], "marina-bay": ["Marina Bay Street Circuit"], "austin": ["Circuit of the Americas"],
    "mexico-city": ["Autódromo Hermanos Rodríguez"], "interlagos": ["Autódromo José Carlos Pace"], "las-vegas": ["Las Vegas Strip Circuit", "Las Vegas Grand Prix"], "lusail": ["Losail International Circuit", "Lusail International Circuit"],
    "yas-marina": ["Yas Marina Circuit"], "imola": ["Autodromo Enzo e Dino Ferrari"], "portimao": ["Autódromo Internacional do Algarve"], "istanbul": ["Istanbul Park"],
}


def views(wm, more):
    """Pictures of the place itself, from the circuit's own category and one level below."""
    more.setdefault("views", {})
    for cid, cats in VIEWS.items():
        if cid in more["views"]:
            continue
        files, todo = {}, [f"Category:{c}" for c in cats]
        for level in range(2):
            subs = []
            for cat in todo[:18]:
                m = wm.query("commons.wikimedia.org", action="query", list="categorymembers", cmtype="file|subcat", cmlimit=150, cmtitle=cat)
                t = [x["title"] for x in m.get("query", {}).get("categorymembers", [])]
                files.update({x[5:]: 0 for x in t if x.startswith("File:")})
                subs += [x for x in t if x.startswith("Category:") and not re.search(r"logo|map|people|driver|trophy|helmet|superbike|motogp|motorcycle|19[0-9]{2}|24 hours|WEC|GT|test", x, re.I)]
            todo = subs
        names = [f for f in files if f.lower().endswith((".jpg", ".jpeg", ".png")) and not NOT_PHOTO.search(f)]
        info = details(wm, names[:200], 1280)
        more["views"][cid] = [{**i, "file": f, "year": int(y[0]) if (y := re.findall(r"(?:19|20)\d\d", i["date"] + " " + f)) else 0} for f, i in info.items()
                              if i["full"] >= 1200 and i["w"] and 1.2 < i["w"] / i["h"] < 3.4]
        FILE.write_text(json.dumps(more, ensure_ascii=False), "utf-8")
        print("views", cid, len(names), len(more["views"][cid]), flush=True)


def merge(wm):
    """Fetch the photos chosen by eye (photo_picks.json) and add them to photos.json."""
    picks, f = json.loads((Path(__file__).parent / "photo_picks.json").read_text("utf-8")), DATA / "photos.json"
    out = json.loads(f.read_text("utf-8"))
    info = details(wm, sorted({x for g in picks["circuits"].values() for x in g}), 1280)
    faces = details(wm, sorted(picks["drivers"].values()), 960)
    slim = lambda i: {k: i[k] for k in ("src", "w", "h", "page", "author", "license")}
    now = date.today().year
    year = lambda i, name: next((int(y) for y in re.findall(r"(?:19|20)\d\d", name + " " + i["date"]) if 1950 <= int(y) <= now), None)
    out["drivers"].update({k: slim(faces[x]) for k, x in picks["drivers"].items() if x in faces})
    out["galleries"] = {c: [{**slim(info[x]), "year": year(info[x], x)} for x in g if x in info and info[x]["license"]] for c, g in picks["circuits"].items()}
    out["circuits"].update({c: {k: v for k, v in g[0].items() if k != "year"} for c, g in out["galleries"].items() if g})
    for c in picks.get("none", []):  # only a drawn map or a picture of something else exists
        out["circuits"].pop(c, None)
    missing = [x for x in [*picks["drivers"].values(), *(y for g in picks["circuits"].values() for y in g)] if x not in info and x not in faces]
    f.write_text(json.dumps(out, ensure_ascii=False), "utf-8")
    print("drivers with a photo:", len(out["drivers"]), "| gallery photos:", sum(map(len, out["galleries"].values())), "| not found:", missing)


if __name__ == "__main__":
    more = json.loads(FILE.read_text("utf-8")) if FILE.exists() else {"drivers": {}, "circuits": {}}
    wm = Wikimedia()
    if sys.argv[1] == "merge":
        merge(wm)
    elif sys.argv[1] == "drivers":
        drivers(wm, more)
    elif sys.argv[1] == "views":
        views(wm, more)
    else:
        circuits(wm, more, sys.argv[2:])
