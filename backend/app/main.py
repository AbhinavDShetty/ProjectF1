import asyncio
import contextlib
import datetime as dt
import logging
from functools import lru_cache

from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel

from . import account, auth, config, daily, game, guard, rain, store, telemetry
from . import live as lv
from .chances import chances
from .config import F1DB_PATH
from .news import news
from .predictor import predictor
from .store import blob, q, race_start

UTC = dt.timezone.utc
log = logging.getLogger("uvicorn.error")


def refresh():
    """Fetch a newer F1DB release and season file if there is one, then drop cached views."""
    from scripts.build_data import refresh_if_new
    if refresh_if_new():
        predictor.at = 0
    for f in (circuit_index, driver_index, constructors, countries, gps, blob):
        f.cache_clear()


async def keep_fresh():
    # Check soon after starting too: a host that sleeps when idle may never stay up for hours.
    wait = 60
    while True:
        await asyncio.sleep(wait)
        wait = 6 * 3600
        try:
            await asyncio.to_thread(refresh)
        except Exception as e:  # offline or file busy: keep the data we have
            log.warning("data refresh failed: %r", e)


async def keep_model_pick():
    """Record the model's own podium pick so it plays by the same deadline as everyone else."""
    while True:
        try:
            await asyncio.to_thread(save_model_pick)
        except Exception as e:
            log.warning("model pick not saved: %r", e)
        await asyncio.sleep(1800)


@contextlib.asynccontextmanager
async def lifespan(_):
    guard.warn()
    if not F1DB_PATH.exists():
        log.warning("First run: downloading the results database (about 15 MB)")
        await asyncio.to_thread(refresh)
    jobs = [asyncio.create_task(lv.live.run()), asyncio.create_task(asyncio.to_thread(predictor.accuracy)),
            asyncio.create_task(keep_fresh()), asyncio.create_task(keep_model_pick())]
    yield
    for j in jobs:
        j.cancel()


# The list of every route is for developers, so a public server does not hand it out.
app = FastAPI(title="F1 dashboard API", lifespan=lifespan, **({"docs_url": None, "redoc_url": None, "openapi_url": None} if config.LIVE else {}))
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.middleware("http")(guard.gate)
app.include_router(auth.router)
app.include_router(account.router)

# Current look of each team: colour, and slug used by formula1.com's image server.
TEAMS = {
    "mercedes": ("Mercedes", "#00D7B6", "mercedes"), "ferrari": ("Ferrari", "#ED1131", "ferrari"),
    "mclaren": ("McLaren", "#F47600", "mclaren"), "red-bull": ("Red Bull", "#4781D7", "redbullracing"),
    "racing-bulls": ("Racing Bulls", "#6C98FF", "racingbulls"), "alpine": ("Alpine", "#00A1E8", "alpine"),
    "haas": ("Haas", "#9C9FA2", "haasf1team"), "audi": ("Audi", "#F50537", "audi"),
    "williams": ("Williams", "#1868DB", "williams"), "aston-martin": ("Aston Martin", "#229971", "astonmartin"),
    "cadillac": ("Cadillac", "#909090", "cadillac"),
}
CDN = "https://media.formula1.com/image/upload/c_lfill,w_{w}/q_auto/v1740000000/common/f1/2026/{path}.webp"


def cutout(driver, constructor):
    """formula1.com names pictures <first 3 of first name><first 3 of last name>01."""
    if constructor not in TEAMS:
        return None
    a = store.slug_ascii(driver["first_name"])[:3] + store.slug_ascii(driver["last_name"])[:3] + "01"
    a = {"kimant01": "andant01"}.get(a, a)  # filed under Andrea
    team = TEAMS[constructor][2]
    return CDN.format(w=880, path=f"{team}/{a}/2026{team}{a}right")


def team(cid):
    if cid in TEAMS:
        name, color, sl = TEAMS[cid]
        return {"id": cid, "name": name, "color": color, "car": CDN.format(w=1200, path=f"{sl}/2026{sl}carright")}
    r = constructors().get(cid)
    return {"id": cid, "name": r["name"] if r else cid, "color": "#8b8b86", "car": None}


@lru_cache(maxsize=1)
def constructors():
    return {r["id"]: r for r in q("select id,name from constructor")}


@lru_cache(maxsize=1)
def countries():
    return {r["id"]: r for r in q("select id,name,alpha2_code code,demonym from country")}


@lru_cache(maxsize=1)
def gps():
    return {r["id"]: r for r in q("select id,name,full_name,country_id from grand_prix")}


def grid_year():
    """Season whose entry list counts as 'current': the one the next race is in."""
    return str(next_race()["date"][:4])


def next_race(now=None):
    now = now or dt.datetime.now(UTC)
    every = [r for s in store.seasons().values() for r in s["races"]]
    # Stay on a race for three hours after the start.
    coming = [r for r in every if race_start(r) + dt.timedelta(hours=3) > now]
    return min(coming, key=race_start) if coming else max(every, key=race_start)


def lineup(year, rnd=None):
    seats = store.seasons()[str(year)]["lineup"]
    if all(not s["rounds"] for s in seats):
        return seats
    want = str(rnd or max(int(r["round"]) for r in store.seasons()[str(year)]["races"]))
    return [s for s in seats if want in _rounds(s["rounds"])]


def _rounds(text):
    out = set()
    for part in str(text).replace(";", ",").split(","):
        a, _, b = part.strip().partition("-")
        if a.isdigit():
            out |= {str(x) for x in range(int(a), int(b or a) + 1)}
    return out


SESSIONS = [("Practice 1", "freePractice1"), ("Sprint Qualifying", "sprintQualifying"), ("Practice 2", "freePractice2"),
            ("Sprint", "sprintRace"), ("Practice 3", "freePractice3"), ("Qualifying", "qualifying")]


def race_card(r):
    c = circuit_index()[r["circuitId"]]
    gp = gps()[r["grandPrixId"]]
    ses = [{"name": n, "start": f"{r[k + 'Date']}T{r.get(k + 'Time', '00:00')[:5]}:00Z"} for n, k in SESSIONS if r.get(k + "Date")]
    ses.append({"name": "Race", "start": race_start(r).isoformat().replace("+00:00", "Z")})
    return {
        "round": int(r["round"]), "year": int(r["date"][:4]), "name": gp["full_name"], "short": gp["name"],
        "official": r["officialName"], "start": ses[-1]["start"], "sessions": sorted(ses, key=lambda s: s["start"]),
        "laps": int(r["laps"]), "distance": float(r["distance"]), "length": float(r["courseLength"]),
        "turns": int(r["turns"]), "sprint": "sprintRaceDate" in r, "circuit": c,
    }


# ------------------------------------------------------------------ circuits
# F1DB files these two under names few fans use.
KNOWN_AS = {"interlagos": "Interlagos", "austin": "Circuit of the Americas"}


@lru_cache(maxsize=1)
def circuit_index():
    photos, tracks = blob("photos.json").get("circuits", {}), blob("tracks.json")
    upcoming = {r["circuitId"] for r in store.seasons()[max(store.seasons())]["races"]}
    span = {r["circuit_id"]: r for r in q("select circuit_id, min(year) a, max(year) b, count(*) n from race group by 1")}
    out = {}
    for c in q("select * from circuit order by name"):
        s = span.get(c["id"], {"a": None, "b": None, "n": 0})
        co = countries()[c["country_id"]]
        out[c["id"]] = {
            "id": c["id"], "name": KNOWN_AS.get(c["id"], c["name"]), "fullName": c["full_name"], "place": c["place_name"],
            "country": co["name"], "cc": co["code"], "type": c["type"], "direction": c["direction"],
            "length": c["length"], "turns": c["turns"], "races": s["n"], "first": s["a"], "last": s["b"],
            "current": c["id"] in upcoming, "photo": photos.get(c["id"]), "path": tracks.get(c["id"], {}).get("path"),
            "lat": c["latitude"], "lng": c["longitude"],
        }
    return out


@app.get("/api/circuits")
def circuits():
    return list(circuit_index().values())


@app.get("/api/circuits/{cid}")
def circuit(cid: str):
    c = circuit_index().get(cid)
    if not c:
        raise HTTPException(404, "No such circuit")
    winners = q("""select r.year, r.round, r.laps, g.name gp, x.driver_id driver, d.name, x.constructor_id constructor,
                   k.name team, x.race_time time, x.race_grid_position_number grid
                   from race r join race_data x on x.race_id=r.id and x.type='RACE_RESULT' and x.position_number=1
                   join driver d on d.id=x.driver_id join constructor k on k.id=x.constructor_id
                   join grand_prix g on g.id=r.grand_prix_id where r.circuit_id=? order by r.date desc""", cid)
    fast = q("""select x.fastest_lap_time time, d.name, d.id driver, r.year from race r
                join race_data x on x.race_id=r.id and x.type='FASTEST_LAP' join driver d on d.id=x.driver_id
                where r.circuit_id=? and x.fastest_lap_time_millis is not null
                and r.circuit_layout_id=(select circuit_layout_id from race where circuit_id=? order by date desc limit 1)
                order by x.fastest_lap_time_millis limit 1""", cid, cid)
    # Two drivers could share a winning car in the 1950s, which gives that race two rows. Count it once.
    raced = list({(w["year"], w["round"]): w for w in reversed(winners) if w["grid"]}.values())
    count = {}
    for w in winners:
        count.setdefault(w["driver"], [w["name"], 0])[1] += 1
    kings = sorted(({"driver": k, "name": v[0], "wins": v[1]} for k, v in count.items()), key=lambda x: -x["wins"])[:5]
    best = lambda sql: q(sql + " where r.circuit_id=? group by 1 order by n desc, max(r.date) desc limit 5", cid)
    team_wins = best("""select x.constructor_id id, k.name, count(distinct r.id) n from race r join race_data x on x.race_id=r.id
                        and x.type='RACE_RESULT' and x.position_number=1 join constructor k on k.id=x.constructor_id""")
    poles = best("""select x.driver_id id, d.name, count(*) n from race r join race_data x on x.race_id=r.id
                    and x.type='RACE_RESULT' and x.race_pole_position=1 join driver d on d.id=x.driver_id""")
    past = q("""select r.id, r.year, r.laps, r.distance, g.full_name gp from race r join grand_prix g on g.id=r.grand_prix_id
                where r.circuit_id=? and exists (select 1 from race_data x where x.race_id=r.id and x.type='RACE_RESULT')
                order by r.date desc limit 1""", cid)
    latest = {**past[0], "top": q("""select x.position_number pos, x.driver_id driver, d.name, k.name team, k.id constructor, x.race_time time,
                                     x.race_gap gap, x.race_grid_position_text grid, x.race_points points from race_data x
                                     join driver d on d.id=x.driver_id join constructor k on k.id=x.constructor_id
                                     where x.race_id=? and x.type='RACE_RESULT' and x.position_number<=10 order by 1""", past[0]["id"])} if past else None
    for e in (latest or {}).get("top", []):
        e["color"] = team(e.pop("constructor"))["color"]
    # Lap lengths this circuit has raced on, oldest first.
    layouts = q("""select r.circuit_layout_id id, min(r.year) a, max(r.year) b, count(*) n, l.length, l.turns from race r
                   join circuit_layout l on l.id=r.circuit_layout_id where r.circuit_id=? group by 1 order by max(r.year), min(r.year)""", cid)
    today = dt.date.today().isoformat()
    ahead = sorted((r for s in store.seasons().values() for r in s["races"] if r["circuitId"] == cid and r["date"] >= today), key=lambda r: r["date"])
    back = [w for w in raced if w["grid"]]
    return {**c, "winners": winners, "record": fast[0] if fast else None, "kings": kings,
            "poleWins": sum(w["grid"] == 1 for w in raced) / len(raced) if raced else None,
            "teams": team_wins, "poles": poles, "latest": latest, "layouts": layouts, "next": race_card(ahead[0]) if ahead else None,
            "furthest": max(back, key=lambda w: w["grid"]) if back else None, "gallery": blob("photos.json").get("galleries", {}).get(cid, [])}


# ------------------------------------------------------------------ drivers
@lru_cache(maxsize=1)
def driver_index():
    year = grid_year()
    now = {s["driver"]: s["constructor"] for s in lineup(year)}
    photos = blob("photos.json").get("drivers", {})
    span = {r["driver_id"]: r for r in q("""select driver_id, min(year) a, max(year) b from season_driver
                                            where total_race_starts > 0 group by 1""")}
    # Team a driver started most races for.
    team_of, teams_of = {}, {}
    for r in q("""select driver_id, constructor_id, count(*) n from race_data where type='RACE_RESULT'
                  group by 1,2 order by n"""):
        team_of[r["driver_id"]] = r["constructor_id"]
        teams_of.setdefault(r["driver_id"], []).insert(0, constructors()[r["constructor_id"]]["name"])
    out = {}
    for d in q("select * from driver order by last_name"):
        if d["id"] not in span and d["id"] not in now:
            continue  # test and reserve drivers who never started a race
        co = countries()[d["nationality_country_id"]]
        s = span.get(d["id"], {"a": int(year), "b": int(year)})
        cid = now.get(d["id"]) or team_of.get(d["id"])
        out[d["id"]] = {
            "id": d["id"], "name": d["name"], "first": d["first_name"], "last": d["last_name"], "code": d["abbreviation"],
            "number": d["permanent_number"], "country": co["name"], "cc": co["code"], "nationality": co["demonym"],
            "born": d["date_of_birth"], "died": d["date_of_death"], "birthplace": d["place_of_birth"],
            "titles": d["total_championship_wins"], "starts": d["total_race_starts"], "wins": d["total_race_wins"],
            "podiums": d["total_podiums"], "poles": d["total_pole_positions"], "fastest": d["total_fastest_laps"],
            "points": float(d["total_points"]), "from": s["a"], "to": s["b"], "current": d["id"] in now,
            "team": team(cid) if cid else None, "teams": teams_of.get(d["id"], []), "photo": photos.get(d["id"]),
            "cutout": cutout(d, now[d["id"]]) if d["id"] in now else None,
        }
    return out


@app.get("/api/drivers")
def drivers():
    return list(driver_index().values())


@app.get("/api/drivers/{did}")
def driver(did: str):
    d = driver_index().get(did)
    if not d:
        raise HTTPException(404, "No such driver")
    seasons = q("""select s.year, s.position_text pos, s.total_race_starts starts, s.total_race_wins wins,
                   s.total_podiums podiums, s.total_pole_positions poles, s.total_points points,
                   (select group_concat(distinct k.name) from race r join race_data x on x.race_id=r.id and x.type='RACE_RESULT'
                    join constructor k on k.id=x.constructor_id where r.year=s.year and x.driver_id=s.driver_id) team
                   from season_driver s where s.driver_id=? and s.total_race_starts>0 order by s.year desc""", did)
    recent = q("""select r.year, r.round, g.name gp, r.circuit_id circuit, x.position_text pos,
                  x.race_grid_position_text grid, x.race_points points, x.race_reason_retired reason
                  from race_data x join race r on r.id=x.race_id join grand_prix g on g.id=r.grand_prix_id
                  where x.type='RACE_RESULT' and x.driver_id=? order by r.date desc limit 10""", did)
    return {**d, "seasons": seasons, "recent": recent}


@app.get("/api/compare")
def compare(a: str, b: str):
    ix = driver_index()
    if a not in ix or b not in ix:
        raise HTTPException(404, "No such driver")
    duel = q("""select r.year, x.position_number pa, y.position_number pb, x.race_qualification_position_number qa,
                y.race_qualification_position_number qb, x.constructor_id=y.constructor_id mates
                from race_data x join race_data y on y.race_id=x.race_id and y.type=x.type and y.driver_id=?
                join race r on r.id=x.race_id where x.type='RACE_RESULT' and x.driver_id=?""", b, a)

    def score(rows, i, j):
        both = [r for r in rows if r[i] and r[j]]
        return {"a": sum(r[i] < r[j] for r in both), "b": sum(r[j] < r[i] for r in both)}

    mates = [r for r in duel if r["mates"]]
    return {"a": ix[a], "b": ix[b], "together": len(duel), "race": score(duel, "pa", "pb"), "quali": score(duel, "qa", "qb"),
            "mates": {"races": len(mates), "race": score(mates, "pa", "pb"), "quali": score(mates, "qa", "qb")}}


# ------------------------------------------------------------------ season
@app.get("/api/calendar/{year}")
def calendar(year: int):
    s = store.seasons().get(str(year))
    if not s:
        raise HTTPException(404, "No calendar for that year")
    win = {r["round"]: r for r in q("""select r.round, x.driver_id driver, d.name, x.constructor_id constructor from race r
           join race_data x on x.race_id=r.id and x.type='RACE_RESULT' and x.position_number=1
           join driver d on d.id=x.driver_id where r.year=?""", year)}
    now = dt.datetime.now(UTC)
    if any(race_start(r) < now and int(r["round"]) not in win for r in s["races"]):
        names = driver_index()
        for rnd, res in store.fastf1_results(year, "race").items():
            w = next((e for e in res if e["pos"] == 1), None)
            if rnd not in win and w:
                win[rnd] = {"driver": w["driver"], "name": names.get(w["driver"], {}).get("name", w["driver"]), "constructor": w["constructor"]}
    out = []
    for r in s["races"]:
        w = win.get(int(r["round"]))
        out.append({**race_card(r), "done": race_start(r) + dt.timedelta(hours=3) < now,
                    "winner": {**w, "color": team(w["constructor"])["color"]} if w else None})
    return {"year": year, "years": sorted(int(y) for y in store.seasons()), "races": out}


@app.get("/api/standings/{year}")
def standings(year: int):
    ix = driver_index()
    if year == dt.datetime.now(UTC).year and not q("select 1 from season_driver_standing where year=? limit 1", year):
        year -= 1  # before the first race of a season, the last one still stands
    d = q("""select s.position_text pos, s.driver_id id, d.name, s.points, t.total_race_wins wins, t.total_podiums podiums,
             (select constructor_id from race_data x join race r on r.id=x.race_id where r.year=s.year and
              x.type='RACE_RESULT' and x.driver_id=s.driver_id order by r.date desc limit 1) team
             from season_driver_standing s join driver d on d.id=s.driver_id
             left join season_driver t on t.year=s.year and t.driver_id=s.driver_id
             where s.year=? order by s.position_display_order""", year)
    c = q("""select s.position_text pos, s.constructor_id id, s.points from season_constructor_standing s
             where s.year=? order by s.position_display_order""", year)
    if not d:
        raise HTTPException(404, "No standings for that year")
    prog = {}
    top = [r["id"] for r in d[:6]]
    marks = ",".join("?" * len(top))
    for r in q(f"""select r.round, s.driver_id id, s.points from race_driver_standing s join race r on r.id=s.race_id
                   where r.year=? and s.driver_id in ({marks}) order by r.round""", year, *top):
        prog.setdefault(r["id"], []).append([r["round"], float(r["points"])])
    names = {r["id"]: r for r in d}
    return {
        "year": year, "years": [r["year"] for r in q("select distinct year from season_driver_standing order by year desc")],
        "drivers": [{**r, "points": float(r["points"]), "team": team(r["team"]) if r["team"] else None,
                     "cutout": ix.get(r["id"], {}).get("cutout")} for r in d],
        "constructors": [{**r, "points": float(r["points"]), **{k: v for k, v in team(r["id"]).items() if k != "id"}} for r in c],
        "progress": [{"id": i, "name": names[i]["name"], "color": team(names[i]["team"])["color"] if names[i]["team"] else "#888",
                      "points": prog.get(i, [])} for i in top],
    }


@app.get("/api/next-race")
def upcoming():
    r = next_race()
    last = q("""select r.year, d.name, d.id driver, x.constructor_id constructor from race r
                join race_data x on x.race_id=r.id and x.type='RACE_RESULT' and x.position_number=1
                join driver d on d.id=x.driver_id where r.circuit_id=? order by r.date desc limit 1""", r["circuitId"])
    return {**race_card(r), "lastWinner": last[0] if last else None}


def predict_next():
    r = next_race()
    year = int(r["date"][:4])
    grid, stage = None, "before-qualifying"
    quali = dt.datetime.fromisoformat(f"{r['qualifyingDate']}T{r['qualifyingTime'][:5]}:00").replace(tzinfo=UTC)
    if dt.datetime.now(UTC) > quali + dt.timedelta(hours=1):
        res = store.fastf1_results(year, "qualifying", ttl=300).get(int(r["round"]))
        if res:
            grid, stage = {e["driver"]: e["pos"] for e in res}, "after-qualifying"
    seats = lineup(year, r["round"])
    if grid:  # trust who actually took part over the entry list
        by = {s["driver"]: s for s in seats}
        seats = [by.get(e["driver"]) or {"driver": e["driver"], "constructor": e["constructor"]} for e in res]
    wet = rain.chance(r)
    return r, stage, wet, predictor.predict(r, seats, grid, wet["chance"])


@app.get("/api/prediction")
def prediction():
    r, stage, wet, out = predict_next()
    ix, st = driver_index(), predictor.ready()
    return {
        "race": race_card(r), "stage": stage, "opener": int(r["round"]) == 1, "rain": wet,
        "trainedOn": len(st["data"]), "upTo": st["races"][-1]["date"],
        "wetRaces": sum(x["rain"] >= 1 for x in st["races"]),
        "drivers": [{**p, "id": p["driver"], "name": ix.get(p["driver"], {}).get("name", p["driver"]),
                     "last": ix.get(p["driver"], {}).get("last", p["driver"]), "code": ix.get(p["driver"], {}).get("code"),
                     "cutout": ix.get(p["driver"], {}).get("cutout"), "photo": ix.get(p["driver"], {}).get("photo"),
                     "team": team(p["constructor"])} for p in out],
    }


@app.get("/api/accuracy")
def accuracy():
    return predictor.accuracy()


# ------------------------------------------------------------------ news + live
@app.get("/api/news")
async def get_news():
    n = await news()
    return {"items": n["items"], "failed": n["failed"], "at": n["at"]}


async def race_info(year, date):
    """Our record of the race on a date: (round, scheduled laps, {driver code: strength}, {code: driver})."""
    key = (year, date)
    if key not in _info:
        def work():
            near = store.q("""select round, laps, scheduled_laps from race where year=? and abs(julianday(date)-julianday(?))<=1""", year, date)
            code = {r["id"]: r["abbreviation"] for r in store.q("select id, abbreviation from driver")}
            if near:
                rnd, laps = near[0]["round"], near[0]["scheduled_laps"] or near[0]["laps"]
                s = predictor.strengths_before(year, rnd)
            else:
                r, _, _, out = predict_next()
                rnd, laps, s = int(r["round"]), int(r["laps"]), {p["driver"]: p["strength"] for p in out}
            return rnd, laps, {code.get(d, d): v for d, v in s.items()}
        _info[key] = await asyncio.to_thread(work)
    return _info[key]


_info = {}


async def add_chances(snap, total=None):
    """Attach a win and podium chance to every running car of a race snapshot."""
    if snap["session"]["name"] != "Race" or not snap["rows"]:
        return snap
    _, laps, strength = await race_info(snap["session"]["year"], snap.get("date") or dt.datetime.now(UTC).date().isoformat())
    total = total or laps
    low = min(strength.values(), default=0)
    cars, rows = [], []
    for i, r in enumerate(snap["rows"]):
        if r["out"]:
            continue
        pos, gap = r["pos"] or i + 1, r.get("gap")
        # Lapped cars come as text; the basic feed has no gaps, so assume a typical spread.
        g = gap if isinstance(gap, (int, float)) else 90 if gap else 0 if pos == 1 else 2.5 * (pos - 1) * min(1, snap["lap"] / 10)
        if cars:  # a car in the pits keeps its old gap for a while, so never let it beat the car ahead
            g = max(g, cars[-1]["gap"])
        cars.append({"gap": g, "pos": pos, "stops": r.get("pits") or 0, "strength": strength.get(r["code"], low)})
        rows.append(r)
    left = 0 if snap["state"] == "CHEQUERED" or snap.get("official") else max(1, total - snap["lap"] + 1)
    got = chances(cars, left, total)
    if got:
        for r, w, p in zip(rows, *got):
            r["win"], r["podium"] = round(w, 4), round(p, 4)
    snap["totalLaps"] = snap.get("totalLaps") or total
    return snap


@app.get("/api/live")
async def get_live():
    s = lv.live.sessions
    now = dt.datetime.now(UTC).isoformat()
    if lv.live.data and "win" not in (lv.live.data["rows"] or [{}])[0]:
        try:
            await add_chances(lv.live.data)
        except Exception as e:  # chances are an extra; never lose the timing screen over them
            log.warning("live chances failed: %r", e)
        lap = {r["code"]: r["win"] for r in lv.live.data["rows"] if "win" in r}
        if lap:
            lv.live.trail[lv.live.data["lap"]] = lap
    nxt = next((x for x in s if x["date_start"] > now), None)
    return {"active": bool(lv.live.active), "source": lv.live.source, "error": lv.live.error,
            "richFeed": lv.api.has_login, "data": lv.live.data,
            "trail": chart(lv.live.trail),
            "next": {"name": nxt["session_name"], "circuit": nxt["circuit_short_name"], "start": nxt["date_start"]} if nxt else None}


@app.get("/api/replays")
async def replays():
    now = dt.datetime.now(UTC)
    s = await lv.live.schedule()
    past = [x for x in s if x["session_name"] == "Race" and dt.datetime.fromisoformat(x["date_end"]) + lv.POST < now]
    if not past:  # January: this year has no races yet
        past = [x for x in await lv.api.get("sessions", f"year={now.year - 1}&session_name=Race") if not x.get("is_cancelled")]
    return [{"key": x["session_key"], "name": x["circuit_short_name"], "country": x["country_name"], "date": x["date_start"][:10]}
            for x in reversed(past)]


async def _replay(key):
    try:
        return await lv.replay(key)
    except KeyError:
        raise HTTPException(404, "That race is not available to replay")
    except lv.httpx.HTTPError:
        raise HTTPException(503, "The timing archive is busy. Try again in a minute.")


@app.get("/api/replays/{key}")
async def replay_meta(key: int):
    s = await _replay(key)
    a, b = lv.replay_span(s)
    return {"start": a, "end": b, "trace": s.trace, "totalLaps": s.total_laps,
            "laps": sorted({n: min(l[n][0] for l in s.laps.values() if n in l) for l in s.laps.values() for n in l}.items())}


@app.get("/api/replays/{key}/at")
async def replay_at(key: int, t: float):
    s = await _replay(key)
    return await add_chances(lv.snapshot(s, t, final=True), s.total_laps)


def chart(trail):
    """Win chance by lap for the drivers who mattered most."""
    best = {}
    for lap in trail.values():
        for c, w in lap.items():
            best[c] = max(best.get(c, 0), w)
    top = sorted(best, key=best.get, reverse=True)[:5]
    return [{"code": c, "points": [[n, trail[n].get(c, 0)] for n in sorted(trail)]} for c in top]


_trails = {}


@app.get("/api/replays/{key}/chances")
async def replay_chances(key: int):
    if key not in _trails:
        s = await _replay(key)
        trail = {}
        for lap in range(2, s.total_laps + 1):
            t = min(x[lap][0] for x in s.laps.values() if lap in x) + 1
            snap = await add_chances(lv.snapshot(s, t, final=True), s.total_laps)
            trail[lap] = {r["code"]: r["win"] for r in snap["rows"] if "win" in r}
        end = await add_chances(lv.snapshot(s, lv.replay_span(s)[1], final=True), s.total_laps)
        trail[s.total_laps + 1] = {r["code"]: r["win"] for r in end["rows"] if "win" in r}
        _trails[key] = chart(trail)
    return _trails[key]


@app.get("/api/credits")
def credits():
    p, d, c = blob("photos.json"), driver_index(), circuit_index()
    # Every driver and circuit photo in use, with its licence.
    pick = lambda kind, ix: [{"name": ix[k]["name"], **{f: v[f] for f in ("author", "license", "page")}} for k, v in p.get(kind, {}).items() if k in ix]
    more = [{"name": c[k]["name"], **{f: v[f] for f in ("author", "license", "page")}} for k, g in p.get("galleries", {}).items() if k in c for v in g]
    seen, tracks = set(), []
    for x in pick("circuits", c) + more:
        if x["page"] not in seen:
            seen.add(x["page"])
            tracks.append(x)
    return {"drivers": pick("drivers", d), "circuits": tracks}


# ------------------------------------------------------------------ podium game
def podiums(year):
    return {r["round"]: [e["driver"] for e in sorted((e for e in r["entries"] if e["pos"]), key=lambda e: e["pos"])[:3]]
            for r in predictor.ready()["races"] if r["year"] == year}


def save_model_pick():
    r, _, _, out = predict_next()
    if dt.datetime.now(UTC) < race_start(r):
        game.save("model", int(r["date"][:4]), int(r["round"]), [p["driver"] for p in out[:3]])


def fail(e):
    raise HTTPException(400, str(e))


class Join(BaseModel):
    name: str


class Picks(BaseModel):
    picks: list[str]


@app.post("/api/game/join")
def game_join(body: Join, req: Request):
    try:
        if guard.reserved(body.name.strip()):
            fail("That name could be mistaken for the people who run this site. Pick another.")
        r, u = game.join(body.name, guard.who(req)), auth.user(req)
        if u:
            game.link(u["id"], r["id"])
        return r
    except game.GameError as e:
        fail(e)


def gamer(req, token):
    """The player of the signed-in account on any device, else the one this browser keeps. The first meeting links them."""
    u, mine = auth.user(req), game.player(token)
    if not u:
        return mine
    own = game.linked(u["id"])
    if not own and mine and game.link(u["id"], mine["id"]):
        own = mine
    return own


@app.get("/api/game")
def game_state(req: Request, x_player: str = Header("")):
    r = next_race()
    year, rnd = int(r["date"][:4]), int(r["round"])
    me = gamer(req, x_player)
    done = podiums(year)
    ix = driver_index()
    name = lambda ids: [{"id": d, "name": ix.get(d, {}).get("last", d)} for d in ids]
    last = max(done, default=0)
    locked = dt.datetime.now(UTC) >= race_start(r)
    past = None
    if last:
        mine, model = game.pick_of(me["id"], year, last) if me else None, game.pick_of("model", year, last)
        side = lambda p: {"picks": name(p), "points": game.score(p, done[last])} if p else None
        card = next(x for x in store.seasons()[str(year)]["races"] if int(x["round"]) == last)
        past = {"race": gps()[card["grandPrixId"]]["name"], "podium": name(done[last]), "me": side(mine), "model": side(model)}
    return {"race": race_card(r), "locked": locked, "me": me, "pick": game.pick_of(me["id"], year, rnd) if me else None,
            # The model's pick stays hidden until you have made yours.
            "model": name(game.pick_of("model", year, rnd) or []) if me and (locked or game.pick_of(me["id"], year, rnd)) else None,
            "drivers": [ix[s["driver"]] for s in lineup(year, rnd)], "board": game.board(year, done)[:50], "last": past,
            "rules": {"exact": game.EXACT, "podium": game.ON_PODIUM, "perfect": game.PERFECT}}


@app.post("/api/game/picks")
def game_pick(body: Picks, req: Request, x_player: str = Header("")):
    me = gamer(req, x_player)
    if not me:
        raise HTTPException(401, "Choose a player name first.")
    r = next_race()
    if dt.datetime.now(UTC) >= race_start(r):
        fail("Picks closed when the race started.")
    year, rnd = int(r["date"][:4]), int(r["round"])
    seats = {s["driver"] for s in lineup(year, rnd)}
    if len(body.picks) != 3 or len(set(body.picks)) != 3 or not set(body.picks) <= seats:
        fail("Pick three different drivers from this race.")
    game.save(me["id"], year, rnd, body.picks)
    save_model_pick()
    return {"ok": True}


# ------------------------------------------------------------------ account, daily question and streak
class Guess(BaseModel):
    day: int
    pick: str


class Kept(BaseModel):
    day: int
    past: list[tuple[int, str]]


def asked(day):
    if not daily.near(day):
        fail("That is not today's question.")
    return daily.question(day, circuit_index().values())


@app.get("/api/me")
def me(day: int, req: Request, res: Response):
    """Who is signed in, with their streak. Never an error for guests."""
    res.headers["Cache-Control"] = "no-store"
    u = auth.user(req, res)
    return {"user": u and {k: v for k, v in u.items() if k not in ("id", "sid", "began")}, "streak": daily.streak(daily.history(u["id"]), day) if u else None, "google": auth.google_ready()}


@app.get("/api/daily")
def daily_get(day: int, req: Request, res: Response):
    res.headers["Cache-Control"] = "no-store"
    right, opts = asked(day)
    u = auth.user(req)
    mine = next((p for d, _, p in daily.history(u["id"]) if d == day), None) if u else None
    return {"day": day, "path": right["path"], "options": [{"id": c["id"], "name": c["name"]} for c in opts],
            "pick": mine, "answer": right["id"] if mine else None}


@app.post("/api/daily")
def daily_post(body: Guess, req: Request):
    """Guests get the verdict too; their browser keeps it."""
    right, opts = asked(body.day)
    if body.pick not in {c["id"] for c in opts}:
        fail("Pick one of the four tracks.")
    u = auth.user(req)
    if u:
        daily.answer(u["id"], body.day, body.pick, body.pick == right["id"])
    return {"answer": right["id"], "streak": daily.streak(daily.history(u["id"]), body.day) if u else None}


@app.post("/api/daily/import")
def daily_import(body: Kept, req: Request):
    """Carry a guest's answers into their account: all of them into a new one, else only today's."""
    u = auth.user(req)
    if not u:
        raise HTTPException(401, "Sign in first.")
    asked(body.day)
    fresh = not daily.history(u["id"])
    for day, pick in body.past[-90:]:
        if day == body.day or (fresh and body.day - 90 < day < body.day):
            right, opts = daily.question(day, circuit_index().values())
            if pick in {c["id"] for c in opts}:
                daily.answer(u["id"], day, pick, pick == right["id"])
    return daily.streak(daily.history(u["id"]), body.day)


# ------------------------------------------------------------------ what if
SCORING = {
    "2010": ("2010 to now: 25, 18, 15…", [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]),
    "2003": ("2003 to 2009: 10, 8, 6…", [10, 8, 6, 5, 4, 3, 2, 1]),
    "1991": ("1991 to 2002: 10, 6, 4…", [10, 6, 4, 3, 2, 1]),
    "medals": ("Wins only", [1]),
}


@app.get("/api/whatif/{year}")
def whatif(year: int):
    """Every result of a season, so the browser can recount the championship. From 1991, when all results counted."""
    last = max(int(y) for y in store.seasons())
    if not 1991 <= year <= last:
        raise HTTPException(404, f"Pick a season from 1991 to {last}")
    own = "2010" if year >= 2010 else "2003" if year >= 2003 else "1991"
    table = SCORING[own][1]
    races = {}
    for r in store.q("""select r.round, g.name gp, r.date, x.type, x.driver_id d, x.position_number pos, x.race_points pts, x.constructor_id c
                        from race r join grand_prix g on g.id=r.grand_prix_id join race_data x on x.race_id=r.id
                        where r.year=? and x.type in ('RACE_RESULT','SPRINT_RACE_RESULT') order by r.round, x.position_display_order""", year):
        race = races.setdefault(r["round"], {"round": r["round"], "name": r["gp"], "done": True, "mult": 1, "order": [], "extra": {}})
        pts = float(r["pts"] or 0)
        if r["type"] == "SPRINT_RACE_RESULT":
            if pts:
                race["extra"][r["d"]] = race["extra"].get(r["d"], 0) + pts
            continue
        if r["pos"] == 1:  # half points for shortened races, double at Abu Dhabi 2014
            race["mult"] = round(pts / table[0] * 2) / 2 or 1
        if r["pos"]:
            race["order"].append(r["d"])
        base = race["mult"] * (table[r["pos"] - 1] if r["pos"] and r["pos"] <= len(table) else 0)
        if pts != base:  # fastest-lap point
            race["extra"][r["d"]] = race["extra"].get(r["d"], 0) + pts - base
    for s in store.seasons().get(str(year), {}).get("races", []):
        n = int(s["round"])
        if n not in races:
            races[n] = {"round": n, "name": gps()[s["grandPrixId"]]["name"], "done": False, "mult": 1, "order": [], "extra": {}}
    ix = driver_index()
    ids = {d for r in races.values() for d in r["order"]} or {s["driver"] for s in lineup(year)}
    cid = {r["driver_id"]: r["constructor_id"] for r in store.q(
        """select x.driver_id, x.constructor_id from race_data x join race r on r.id=x.race_id
           where r.year=? and x.type='RACE_RESULT' order by r.round""", year)}
    now = {s["driver"]: s["constructor"] for s in lineup(year)} if str(year) in store.seasons() else {}
    return {"year": year, "last": last, "own": own, "scoring": [{"id": k, "label": v[0], "points": v[1]} for k, v in SCORING.items()],
            "races": [races[k] for k in sorted(races)],
            "drivers": {d: {"name": ix[d]["name"], "last": ix[d]["last"], "code": ix[d]["code"],
                            "color": team(cid.get(d) or now.get(d) or "")["color"]} for d in ids if d in ix}}


# ------------------------------------------------------------------ calendar feed
def ics(text):
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")


def fold(line):
    """iCalendar lines are at most 75 bytes; longer ones continue after a space."""
    out, cur = [], b""
    for ch in line:
        b = ch.encode()
        if len(cur) + len(b) > 73:
            out.append(cur)
            cur = b" "
        cur += b
    return b"\r\n".join([*out, cur]).decode()


@app.get("/api/feed/{year}.ics")
def feed(year: int, sessions: str = "all", alarm: int = 30):
    s = store.seasons().get(str(year))
    if not s:
        raise HTTPException(404, "No calendar for that year")
    want = {"race": {"Race"}, "main": {"Race", "Qualifying", "Sprint", "Sprint Qualifying"}}.get(sessions)
    stamp = dt.datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apex//F1 calendar//EN", "CALSCALE:GREGORIAN",
           f"X-WR-CALNAME:F1 {year}", "REFRESH-INTERVAL;VALUE=DURATION:PT12H"]
    for r in s["races"]:
        c = race_card(r)
        for x in c["sessions"]:
            if want and x["name"] not in want:
                continue
            a = dt.datetime.fromisoformat(x["start"].replace("Z", "+00:00"))
            b = a + dt.timedelta(minutes=120 if x["name"] == "Race" else 60)
            out += ["BEGIN:VEVENT", f"UID:{year}-{c['round']}-{x['name'].replace(' ', '').lower()}@apex", f"DTSTAMP:{stamp}",
                    f"DTSTART:{a:%Y%m%dT%H%M%SZ}", f"DTEND:{b:%Y%m%dT%H%M%SZ}", "SUMMARY:" + ics(f"F1 {c['short']}: {x['name']}"),
                    "LOCATION:" + ics(f"{c['circuit']['fullName']}, {c['circuit']['place']}")]
            if 0 < alarm <= 1440:
                out += ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + ics(f"{c['short']}: {x['name']}"), f"TRIGGER:-PT{alarm}M", "END:VALARM"]
            out.append("END:VEVENT")
    out.append("END:VCALENDAR")
    return Response("\r\n".join(map(fold, out)) + "\r\n", media_type="text/calendar; charset=utf-8",
                    headers={"Content-Disposition": f'inline; filename="f1-{year}.ics"'})


@app.get("/api/health")
def health():
    return {"ok": True}


# ------------------------------------------------------------------ telemetry (hardcore mode)
async def _tel(job):
    try:
        return await job
    except KeyError:
        raise HTTPException(404, "There is no telemetry for that lap")
    except lv.httpx.HTTPError:
        raise HTTPException(503, "The telemetry archive is busy. Try again in a minute.")


@app.get("/api/telemetry/events/{year}")
async def tel_events(year: int):
    now = dt.datetime.now(UTC).year
    if not telemetry.FIRST <= year <= now:
        raise HTTPException(404, f"Telemetry covers {telemetry.FIRST} to {now}")
    return await _tel(telemetry.events(year))


@app.get("/api/telemetry/circuit/{cid}")
async def tel_circuit(cid: str):
    """Every qualifying and race since 2023 at one circuit, newest first."""
    if cid not in circuit_index():
        raise HTTPException(404, "No such circuit")
    return await _tel(telemetry.at_circuit(cid))


@app.get("/api/telemetry/session/{key}")
async def tel_session(key: int):
    return await _tel(telemetry.session(key))


@app.get("/api/telemetry/lap/{key}/{number}/{lap}")
async def tel_lap(key: int, number: int, lap: int):
    return await _tel(telemetry.trace(key, number, lap))


@app.get("/api/model")
def model_weights():
    """What the prediction model learned: the weight of each factor, before and after qualifying."""
    st = predictor.ready()
    from .predictor import BASE, FEATURES, FULL
    side = lambda m, cols: {FEATURES[c][0]: round(float(w), 3) for c, w in zip(cols, m["w"])}
    a, b = side(st["base"], BASE), side(st["full"], FULL)
    return {"factors": [{"key": k, "label": label, "before": a.get(k), "after": b.get(k)} for k, label, _ in FEATURES],
            "wet": {"spread": round(st["full"]["wet"][0], 3), "skill": round(st["full"]["wet"][1], 3)}, "live": blob("live_model.json")}
