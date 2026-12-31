"""Live timing and race replay.

Both run through snapshot(session, t): "what did the timing screen show at time t".
Live passes the current time and replay passes a moment in a finished race, so the
live screen can be exercised on any past race.
"""
import asyncio
import datetime as dt
import json
import logging
import time
from bisect import bisect_right
from collections import defaultdict

import httpx

from .config import CACHE, OPENF1, OPENF1_PASSWORD, OPENF1_USERNAME, USER_AGENT

log = logging.getLogger("live")
UTC = dt.timezone.utc
ESPN = "https://site.api.espn.com/apis/site/v2/sports/racing/f1/scoreboard"
PRE, POST = dt.timedelta(minutes=15), dt.timedelta(minutes=30)


def ts(s):
    return dt.datetime.fromisoformat(s).timestamp() if s else None


class OpenF1:
    def __init__(self):
        self.c = httpx.AsyncClient(headers={"User-Agent": USER_AGENT}, timeout=40)
        self.gate = asyncio.Lock()
        self.last = 0.0
        self.token, self.token_until = None, 0

    @property
    def has_login(self):
        return bool(OPENF1_USERNAME and OPENF1_PASSWORD)

    async def _auth(self):
        if not self.has_login:
            return {}
        if time.time() > self.token_until - 60:
            r = await self.c.post("https://api.openf1.org/token",
                                  data={"username": OPENF1_USERNAME, "password": OPENF1_PASSWORD})
            r.raise_for_status()
            j = r.json()
            self.token, self.token_until = j["access_token"], time.time() + float(j.get("expires_in", 3600))
        return {"Authorization": f"Bearer {self.token}"}

    async def get(self, path, query=""):
        """One request at a time and under 3/s, the free limit. 404 means 'no rows'."""
        for _ in range(4):
            async with self.gate:
                await asyncio.sleep(max(0, self.last + 0.4 - time.time()))
                r = await self.c.get(f"{OPENF1}/{path}?{query}", headers=await self._auth())
                self.last = time.time()
            if r.status_code == 404:
                return []
            if r.status_code == 429:
                await asyncio.sleep(float(r.headers.get("retry-after") or 5))
                continue
            r.raise_for_status()
            return r.json()
        raise httpx.HTTPError("OpenF1 rate limit")


api = OpenF1()


# ---------------------------------------------------------------- session store
class Session:
    """Rows of one session, indexed by driver and time."""

    def __init__(self, meta):
        self.meta = meta
        self.key = meta["session_key"]
        self.drivers = {}
        self.pos = defaultdict(lambda: ([], []))
        self.gaps = defaultdict(lambda: ([], []))
        self.laps = defaultdict(dict)
        self.stints = defaultdict(list)
        self.pits = defaultdict(list)
        self.rc, self.weather, self.trace = [], [], []
        self.retired = set()
        self.official = {}
        self.since = {}

    def add(self, kind, rows):
        for r in rows:
            n = r.get("driver_number")
            if kind == "drivers":
                self.drivers[n] = {"number": n, "code": r["name_acronym"], "name": (r.get("full_name") or "").title(),
                                   "team": r["team_name"], "color": "#" + (r.get("team_colour") or "888888")}
            elif kind == "position":
                self.pos[n][0].append(ts(r["date"])); self.pos[n][1].append(r["position"])
            elif kind == "intervals":
                self.gaps[n][0].append(ts(r["date"])); self.gaps[n][1].append((r["gap_to_leader"], r["interval"]))
            elif kind == "laps":
                if r.get("date_start"):
                    self.laps[n][r["lap_number"]] = (ts(r["date_start"]), r.get("lap_duration"), r.get("is_pit_out_lap"))
            elif kind == "race_control":
                self.rc.append({"t": ts(r["date"]), "lap": r.get("lap_number"), "flag": r.get("flag"),
                                "category": r.get("category"), "scope": r.get("scope"), "text": r.get("message") or ""})
            elif kind == "weather":
                self.weather.append((ts(r["date"]), {"air": r["air_temperature"], "track": r["track_temperature"],
                                     "rain": bool(r["rainfall"]), "wind": r["wind_speed"], "humidity": r["humidity"]}))
        if kind == "stints":
            self.stints.clear()
            for r in rows:
                self.stints[r["driver_number"]].append(r)
        elif kind == "pit":
            self.pits.clear()
            for r in rows:
                self.pits[r["driver_number"]].append(ts(r["date"]))
        if rows and kind in ("position", "intervals", "race_control", "weather"):
            self.since[kind] = max(r["date"] for r in rows)

    @property
    def lights_out(self):
        first = [laps[1][0] for laps in self.laps.values() if 1 in laps]
        return min(first) if first else ts(self.meta["date_start"])

    @property
    def total_laps(self):
        return max((max(x) for x in self.laps.values() if x), default=0)


def at(series, t):
    i = bisect_right(series[0], t)
    return series[1][i - 1] if i else None


def track_state(rc, t):
    state = "GREEN"
    for m in rc:
        if m["t"] > t:
            break
        text = m["text"].upper()
        if m["category"] == "SafetyCar":
            if "VIRTUAL" in text or "VSC" in text:
                state = "GREEN" if "ENDING" in text else "VSC"
            elif "DEPLOYED" in text:
                state = "SC"
            elif "IN THIS LAP" in text:
                state = "GREEN"
        elif m["flag"] in ("RED", "CHEQUERED"):
            state = m["flag"]
        elif m["scope"] == "Track" and m["flag"] in ("GREEN", "CLEAR"):
            state = "GREEN"
        elif m["scope"] == "Track" and m["flag"] in ("YELLOW", "DOUBLE YELLOW"):
            state = "YELLOW"
        elif "RESUME" in text and state == "RED":
            state = "GREEN"
    return state


def snapshot(s, t, final=False):
    state = track_state(s.rc, t)
    race = s.meta.get("session_type") == "Race"
    leader_lap, rows, best_all = 0, [], None
    for n, d in s.drivers.items():
        cur, last, best, start, dur = 0, None, None, None, None
        for lap in sorted(s.laps[n]):
            t0, length, _ = s.laps[n][lap]
            if t0 > t:
                break
            cur, start, dur = lap, t0, length
            if length and t0 + length <= t:
                last = length
                best = min(best or 1e9, length)
        ended = final and cur and cur == max(s.laps[n])
        over = start and t - start > (dur or 0) + (1 if dur and ended else 180)
        out = bool(race and state != "RED" and ((n in s.retired and (not cur or (ended and over)))
                   or (not final and state != "CHEQUERED" and cur and over)))
        gap = at(s.gaps[n], t)
        stint = next((x for x in reversed(s.stints[n]) if (x.get("lap_start") or 1) <= max(cur, 1)), None)
        ref = dur or last
        progress = min(0.999, (t - start) / ref) if start and ref and not out else None
        rows.append({
            **d, "pos": at(s.pos[n], t), "gap": gap[0] if gap else None, "interval": gap[1] if gap else None,
            "lap": cur, "last": last, "best": best, "out": out,
            "tyre": stint.get("compound") if stint else None,
            "tyreAge": (stint.get("tyre_age_at_start") or 0) + max(0, cur - (stint.get("lap_start") or 1)) if stint else None,
            "pits": sum(1 for p in s.pits[n] if p <= t), "inPit": any(0 <= t - p < 25 for p in s.pits[n]),
            "progress": progress,
        })
        leader_lap = max(leader_lap, cur)
        if best and (best_all is None or best < best_all["time"]):
            best_all = {"code": d["code"], "time": best}
    rows.sort(key=lambda r: (r["out"], r["pos"] or 99))
    # Penalties added after the flag change the result, so end on the official one.
    done = bool(final and s.official and t >= replay_span(s)[1] - 10)
    if done:
        for r in rows:
            r["pos"], r["gap"] = s.official.get(r["number"], (None, None))
            r["interval"] = None
        rows.sort(key=lambda r: r["pos"] or 99)
    w = [x for tt, x in s.weather if tt <= t]
    return {
        "session": {"key": s.key, "name": s.meta["session_name"], "circuit": s.meta["circuit_short_name"],
                    "country": s.meta["country_name"], "year": s.meta["year"]},
        "year": s.meta["year"], "date": s.meta["date_start"][:10], "t": t, "lap": leader_lap, "totalLaps": s.total_laps if final else None, "state": state, "official": done, "rows": rows,
        "fastest": best_all, "weather": w[-1] if w else None,
        "messages": [m for m in s.rc if m["t"] <= t][-40:][::-1],
    }


async def fetch_trace(s):
    """The circuit's shape: one car's coordinates over one clean lap, from the start line."""
    pool = [(dur, n, t0) for n, laps in s.laps.items() for lap, (t0, dur, out) in laps.items() if dur and lap > 1 and not out]
    if not pool:
        return
    dur, n, t0 = min(pool)
    iso = lambda x: dt.datetime.fromtimestamp(x, UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")
    pts = await api.get("location", f"session_key={s.key}&driver_number={n}&date>={iso(t0)}&date<={iso(t0 + dur)}")
    s.trace = [[round((ts(p["date"]) - t0) / dur, 4), p["x"], p["y"]] for p in pts if p["x"] or p["y"]]


# ---------------------------------------------------------------- replay
_replays, _replay_lock = {}, asyncio.Lock()
KINDS = ("drivers", "position", "intervals", "laps", "race_control", "weather", "stints", "pit")


async def replay(key):
    async with _replay_lock:
        if key in _replays:
            return _replays[key]
        f = CACHE / f"session_{key}.json"
        if f.exists():
            raw = json.loads(f.read_text(encoding="utf-8"))
        else:
            meta = await api.get("sessions", f"session_key={key}")
            if not meta:
                raise KeyError(key)
            if ts(meta[0]["date_end"]) + POST.total_seconds() > time.time():
                raise KeyError("not finished")
            raw = {"meta": meta[0]}
            for k in KINDS + ("session_result",):
                raw[k] = await api.get(k, f"session_key={key}")
        s = Session(raw["meta"])
        for k in KINDS:
            s.add(k, raw[k])
        s.retired = {r["driver_number"] for r in raw["session_result"] if r.get("dnf") or r.get("dns")}
        s.official = {r["driver_number"]: (r["position"], r["gap_to_leader"]) for r in raw["session_result"]}
        if raw.get("trace"):
            s.trace = raw["trace"]
        else:
            await fetch_trace(s)
            raw["trace"] = s.trace
            f.write_text(json.dumps(raw), encoding="utf-8")
        while len(_replays) >= 4:
            _replays.pop(next(iter(_replays)))
        _replays[key] = s
        return s


def replay_span(s):
    end = max((t0 + (d or 0) for laps in s.laps.values() for t0, d, _ in laps.values()), default=s.lights_out)
    return s.lights_out - 5, end + 20


# ---------------------------------------------------------------- live
class Live:
    """One poller shared by every visitor, running only inside a session window."""

    def __init__(self):
        self.sessions, self.sessions_at = [], 0
        self.active, self.data, self.source, self.error = None, None, None, None
        self.trail = {}  # lap -> win chances, for the chart

    async def schedule(self):
        if time.time() - self.sessions_at > 3600:
            year, rows = dt.datetime.now(UTC).year, []
            for y in (year, year + 1):
                rows += await api.get("sessions", f"year={y}")
            self.sessions = sorted((r for r in rows if not r.get("is_cancelled")), key=lambda r: r["date_start"])
            self.sessions_at = time.time()
        return self.sessions

    @staticmethod
    def pick(sessions, now):
        for s in sessions:
            if dt.datetime.fromisoformat(s["date_start"]) - PRE <= now <= dt.datetime.fromisoformat(s["date_end"]) + POST:
                return s
        return None

    async def run(self):
        tick, sess = 0, None
        while True:
            wait = 60
            try:
                meta = self.pick(await self.schedule(), dt.datetime.now(UTC))
                if not meta:
                    self.active = self.data = self.source = sess = None
                else:
                    self.active = meta
                    if not sess or sess.key != meta["session_key"]:
                        sess, tick, self.trail = Session(meta), 0, {}
                    try:
                        await self.poll_openf1(sess, tick)
                        self.source, self.data = "openf1", {**snapshot(sess, time.time()), "trace": sess.trace}
                        wait = 5 if api.has_login else 15
                    except httpx.HTTPError as e:
                        # OpenF1 keeps in-progress sessions for signed-in users.
                        log.info("OpenF1 live unavailable (%r), using ESPN", e)
                        self.data, self.source = await self.poll_espn(meta), "espn"
                        wait = 20
                    tick += 1
                self.error = None
            except Exception as e:
                self.error = type(e).__name__
                log.warning("live poll failed: %r", e)
                wait = 30
            await asyncio.sleep(wait)

    async def poll_openf1(self, s, tick):
        key = f"session_key={s.key}"
        kinds = ["position", "intervals", "laps", "race_control"]
        if tick % 6 == 0:
            kinds += ["stints", "pit", "weather"] + (["drivers"] if not s.drivers or tick % 60 == 0 else [])
        if not s.drivers:
            kinds.sort(key=lambda k: k != "drivers")
        for k in kinds:
            if k == "intervals" and s.meta.get("session_type") != "Race":
                continue
            query = key
            if k in s.since:
                query += f"&date>{s.since[k].replace('+00:00', '')}"
            elif k == "laps" and s.total_laps > 2:
                query += f"&lap_number>={s.total_laps - 2}"
            s.add(k, await api.get(k, query))
        if not s.trace and s.total_laps > 3:
            await fetch_trace(s)

    async def poll_espn(self, meta):
        r = await api.c.get(ESPN)
        r.raise_for_status()
        return espn_snapshot(r.json(), meta)


ESPN_TYPE = {"Race": "Race", "Qualifying": "Qual", "Sprint": "SR", "Sprint Qualifying": "SS",
             "Practice 1": "FP1", "Practice 2": "FP2", "Practice 3": "FP3"}


def espn_snapshot(j, meta):
    """Running order only: ESPN's public feed has no gaps or tyres."""
    want, start = ESPN_TYPE.get(meta["session_name"]), ts(meta["date_start"])
    comps = [c for e in j.get("events", []) for c in e.get("competitions", [])]
    near = [c for c in comps if abs(ts(c["date"].replace("Z", "+00:00")) - start) < 5400]
    comp = next((c for c in near if c.get("type", {}).get("abbreviation") == want), near[0] if near else None)
    rows = [{"pos": c.get("order"), "name": c["athlete"]["displayName"],
             "code": c["athlete"].get("abbreviation") or c["athlete"]["displayName"].split()[-1][:3].upper(),
             "color": "#888888", "team": "", "number": None, "out": False}
            for c in (comp or {}).get("competitors", [])]
    st = (comp or {}).get("status", {})
    return {
        "session": {"key": meta["session_key"], "name": meta["session_name"], "circuit": meta["circuit_short_name"],
                    "country": meta["country_name"], "year": meta["year"]},
        "t": time.time(), "lap": st.get("period") or 0, "totalLaps": None,
        "state": "CHEQUERED" if st.get("type", {}).get("state") == "post" else "GREEN",
        "rows": sorted(rows, key=lambda r: r["pos"] or 99), "fastest": None, "weather": None, "messages": [], "trace": [],
    }


live = Live()
