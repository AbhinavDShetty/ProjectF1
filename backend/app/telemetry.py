"""Lap tables and car telemetry for any session since 2023, from OpenF1, kept on disk once fetched."""
import asyncio
import datetime as dt
import json
import re
import time

import numpy as np

from . import live as lv
from .config import CACHE
from .feed import along, clean, moved, sparse
from .store import q as rows

FOLDER = CACHE / "tel"
FIRST = 2023
VERSION = 6  # raise this when the stored shape or the repairs change, so old files are not read again
SETTLED = dt.timedelta(hours=3)
_locks, _years, _fresh = {}, {}, {}


class Young(Exception):
    """Carries a result that is too new to store."""


async def saved(name, make):
    """Read a cached result, or make it once even if several people ask together."""
    f = FOLDER / f"{name}-{VERSION}.json"
    if f.exists():
        return json.loads(f.read_text())
    async with _locks.setdefault(name, asyncio.Lock()):
        if not f.exists():
            out = await make()
            FOLDER.mkdir(exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(out, separators=(",", ":")))
            tmp.replace(f)
            return out
    _locks.pop(name, None)
    return json.loads(f.read_text())


async def events(year):
    """Race weekends of a year with their finished sessions, newest first."""
    hit = _years.get(year)
    if hit and time.time() - hit[0] < 1800:
        return hit[1]
    done = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=40)
    out = {}
    for s in await lv.api.get("sessions", f"year={year}"):
        if s.get("is_cancelled") or dt.datetime.fromisoformat(s["date_end"]) > done:
            continue
        m = out.setdefault(s["meeting_key"], {"key": s["meeting_key"], "place": s["circuit_short_name"], "country": s["country_name"], "sessions": []})
        m["sessions"].append({"key": s["session_key"], "name": s["session_name"], "date": s["date_start"][:10], "race": s["session_type"] == "Race"})
    out = list(out.values())[::-1]
    _years[year] = (time.time(), out)
    return out


async def at_circuit(cid):
    """Qualifying, sprint and race sessions held at a circuit. OpenF1 names places its own way, so match on race dates."""
    day = dt.date.fromisoformat
    held = [(day(r["date"]), r["circuit_id"]) for r in rows("select date, circuit_id from race where year>=?", FIRST)]
    span = range(dt.datetime.now(dt.timezone.utc).year, FIRST - 1, -1)
    years = await asyncio.gather(*(events(y) for y in span), return_exceptions=True)
    if all(isinstance(y, BaseException) for y in years):
        raise years[0]
    years = [[] if isinstance(y, BaseException) else y for y in years]  # one season that will not load does not hide the rest
    weeks, names = [(y, w) for ws in years for y, w in ((int(w["sessions"][0]["date"][:4]), w) for w in ws)], {}
    for _, w in weeks:
        for s in w["sessions"]:
            if s["name"] == "Race":
                hit = next((c for d, c in held if abs((d - day(s["date"])).days) <= 1), None)
                if hit:
                    names[w["place"]] = hit
    return [{"key": s["key"], "name": s["name"], "year": y, "date": s["date"], "race": s["race"]}
            for y, w in weeks if names.get(w["place"]) == cid
            for s in w["sessions"][::-1] if s["race"] or "Qualifying" in s["name"] or "Shootout" in s["name"]]


def struck(messages):
    """Laps the stewards took away, as {(car, lap time or None, lap number or None)}."""
    out = set()
    for m in messages:
        hit = re.search(r"CAR (\d+) .*?(?:TIME (\d+):(\d+\.\d+)|LAP) (DELETED|REINSTATED).*?(?:LAP (\d+)|$)", m or "")
        if hit:
            row = (int(hit[1]), round(int(hit[2]) * 60 + float(hit[3]), 3) if hit[2] else None, int(hit[5]) if hit[5] else None)
            (out.add if hit[4] == "DELETED" else out.discard)(row)
    return out


async def session(key):
    held = _fresh.get(key)
    if held and time.time() - held[0] < 300:
        return held[1]

    async def make():
        q = f"session_key={key}"
        meta = await lv.api.get("sessions", q)
        if not meta:
            raise KeyError(key)
        if dt.datetime.fromisoformat(meta[0]["date_end"]) > dt.datetime.now(dt.timezone.utc):
            raise KeyError(key)
        young = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(meta[0]["date_end"]) < SETTLED
        laps, stints, drivers, rc, weather = [await lv.api.get(k, q) for k in ("laps", "stints", "drivers", "race_control", "weather")]
        t0 = min((lv.ts(x["date_start"]) for x in laps if x["date_start"]), default=0)
        if not laps:
            raise KeyError(key)
        gone, by = struck(m.get("message") for m in rc), {}
        for x in sorted(laps, key=lambda x: x["lap_number"]):
            st = next((s for s in stints if s["driver_number"] == x["driver_number"] and (s["lap_start"] or 1) <= x["lap_number"] <= (s["lap_end"] or 999)), None)
            by.setdefault(x["driver_number"], []).append({
                "n": x["lap_number"], "at": round(lv.ts(x["date_start"]) - t0, 3) if x["date_start"] else None, "t": x["lap_duration"],
                "s": [x["duration_sector_1"], x["duration_sector_2"], x["duration_sector_3"]], "trap": x.get("st_speed"),
                "tyre": st and st["compound"], "age": st and (st["tyre_age_at_start"] or 0) + x["lap_number"] - (st["lap_start"] or 1),
                "stint": st and st["stint_number"], "out": bool(x["is_pit_out_lap"]),
                "del": any(c == x["driver_number"] and (x["lap_duration"] == t if t else x["lap_number"] == n) for c, t, n in gone)})
        flags = [{"lap": m["lap_number"], "text": m["message"]} for m in rc if m.get("category") == "SafetyCar" and m.get("lap_number")]
        heat = [w["track_temperature"] for w in weather if w.get("track_temperature") is not None]
        out = {
            "key": key, "name": meta[0]["session_name"], "place": meta[0]["circuit_short_name"], "year": meta[0]["year"], "race": meta[0]["session_type"] == "Race",
            "track": round(float(np.mean(heat)), 1) if heat else None,
            "rain": any(w.get("rainfall") for w in weather), "safety": flags, "start": t0,
            "drivers": [{"number": d["driver_number"], "code": d["name_acronym"], "name": (d["full_name"] or "").title(), "team": d["team_name"],
                         "color": "#" + (d["team_colour"] or "888888"), "laps": by[d["driver_number"]]} for d in drivers if d["driver_number"] in by]}
        if young:  # times are still being corrected, so do not keep this for good
            _fresh[key] = (time.time(), out)
            raise Young(out)
        return out
    try:
        return await saved(f"s{key}", make)
    except Young as e:
        return e.args[0]


async def _rows(s, number, lap):
    """One lap as it came: its times in seconds from the line, car rows and position rows in metres."""
    d = next((d for d in s["drivers"] if d["number"] == number), None)
    x = next((x for x in d["laps"] if x["n"] == lap), None) if d else None
    if not x or not x["t"] or x["at"] is None:
        raise KeyError(lap)
    a, dur = s["start"] + x["at"], x["t"]
    iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")
    q = f"session_key={s['key']}&driver_number={number}&date>={iso(a - 1)}&date<={iso(a + dur + 1)}"
    car = sorted((c for c in await lv.api.get("car_data", q) if c["speed"] is not None), key=lambda c: c["date"])
    loc = [[lv.ts(p["date"]) - a, p["x"] / 10, p["y"] / 10, p["z"] / 10] for p in await lv.api.get("location", q) if p["x"] or p["y"]]
    if len(car) < dur or len(loc) < dur:
        raise KeyError(lap)
    return np.append(np.arange(0, dur - 0.05, 0.2), dur), [lv.ts(c["date"]) - a for c in car], car, moved(loc)


async def road(key, year):
    """The path of a good lap from another session of the same weekend, or None."""
    async def make():
        week = next((w for w in await events(year) if any(s["key"] == key for s in w["sessions"])), None)
        for other in sorted((s for s in (week or {"sessions": []})["sessions"] if s["key"] != key), key=lambda s: "Qualifying" not in s["name"])[:3]:
            s = await session(other["key"])
            laps = sorted((x["t"], d["number"], x["n"]) for d in s["drivers"] for x in d["laps"] if x["t"] and x["at"] is not None and not x["out"])
            for _, number, n in laps[:2]:
                try:
                    t, _, _, loc = await _rows(s, number, n)
                except KeyError:
                    continue
                if not sparse(loc):
                    return [[round(float(np.interp(q, loc[:, 0], loc[:, c])), 1) for c in (1, 2, 3)] for q in t]
        return None
    return await saved(f"p{key}", make)


async def trace(key, number, lap):
    """One lap at 5 samples a second: measured speed, throttle, brake, gear, revs, wing and position."""
    async def make():
        s = await session(key)
        t, when, car, loc = await _rows(s, number, lap)
        r = clean(t, [[q, c["speed"], c["n_gear"], c["throttle"], c["brake"], c["rpm"]] for q, c in zip(when, car)], loc)
        v = r["v"]
        dist = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 7.2 * np.diff(t))]
        last = np.clip(np.searchsorted(when, t, "right") - 1, 0, len(car) - 1)
        known = await road(key, s["year"]) if sparse(loc) else None
        x, y, z = along(t, v, loc, known) if known else (np.interp(t, loc[:, 0], loc[:, c]) for c in (1, 2, 3))
        return {"t": t.round(3).tolist(), "d": dist.round(1).tolist(), "v": v.round(1).tolist(), "thr": r["thr"].round().astype(int).tolist(),
                "brk": r["brk"].tolist(), "on": [[round(a, 2), round(b, 2)] for a, b in r["on"]], "gear": r["gear"].tolist(), "rpm": r["rpm"].round().astype(int).tolist(),
                # 10, 12 and 14 mean the DRS flap is open. 2026 cars do not report a wing state.
                "drs": np.isin([c["drs"] or 0 for c in car], (10, 12, 14))[last].astype(int).tolist(),
                "x": x.round(1).tolist(), "y": y.round(1).tolist(), "z": z.round(1).tolist(), "est": r["est"].tolist()}
    return await saved(f"t{key}-{number}-{lap}", make)
