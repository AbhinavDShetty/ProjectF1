"""Lap tables and car telemetry for any session since 2023, from OpenF1, kept on disk once fetched."""
import asyncio
import datetime as dt
import json
import time

import numpy as np

from . import live as lv
from .config import CACHE

FOLDER = CACHE / "tel"
FIRST = 2023
_locks, _years = {}, {}


async def saved(name, make):
    """Read a cached result, or make it once even if several people ask together."""
    f = FOLDER / f"{name}.json"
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


async def session(key):
    async def make():
        q = f"session_key={key}"
        meta = await lv.api.get("sessions", q)
        if not meta:
            raise KeyError(key)
        if dt.datetime.fromisoformat(meta[0]["date_end"]) > dt.datetime.now(dt.timezone.utc):
            raise KeyError(key)
        laps, stints, drivers, rc, weather = [await lv.api.get(k, q) for k in ("laps", "stints", "drivers", "race_control", "weather")]
        t0 = min((lv.ts(x["date_start"]) for x in laps if x["date_start"]), default=0)
        by = {}
        for x in laps:
            st = next((s for s in stints if s["driver_number"] == x["driver_number"] and (s["lap_start"] or 1) <= x["lap_number"] <= (s["lap_end"] or 999)), None)
            by.setdefault(x["driver_number"], []).append({
                "n": x["lap_number"], "at": round(lv.ts(x["date_start"]) - t0, 3) if x["date_start"] else None, "t": x["lap_duration"],
                "s": [x["duration_sector_1"], x["duration_sector_2"], x["duration_sector_3"]], "trap": x.get("st_speed"),
                "tyre": st and st["compound"], "age": st and (st["tyre_age_at_start"] or 0) + x["lap_number"] - (st["lap_start"] or 1),
                "stint": st and st["stint_number"], "out": bool(x["is_pit_out_lap"])})
        flags = [{"lap": m["lap_number"], "text": m["message"]} for m in rc if m.get("category") == "SafetyCar" and m.get("lap_number")]
        return {
            "key": key, "name": meta[0]["session_name"], "place": meta[0]["circuit_short_name"], "year": meta[0]["year"], "race": meta[0]["session_type"] == "Race",
            "track": round(float(np.mean([w["track_temperature"] for w in weather])), 1) if weather else None,
            "rain": any(w["rainfall"] for w in weather), "safety": flags, "start": t0,
            "drivers": [{"number": d["driver_number"], "code": d["name_acronym"], "name": (d["full_name"] or "").title(), "team": d["team_name"],
                         "color": "#" + (d["team_colour"] or "888888"), "laps": by[d["driver_number"]]} for d in drivers if d["driver_number"] in by]}
    return await saved(f"s{key}", make)


async def trace(key, number, lap):
    """One lap at 5 samples a second: measured speed, throttle, brake, gear, revs, wing and position."""
    async def make():
        s = await session(key)
        d = next((d for d in s["drivers"] if d["number"] == number), None)
        x = next((x for x in d["laps"] if x["n"] == lap), None) if d else None
        if not x or not x["t"] or x["at"] is None:
            raise KeyError(lap)
        a, dur = s["start"] + x["at"], x["t"]
        iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")
        q = f"session_key={key}&driver_number={number}&date>={iso(a - 1)}&date<={iso(a + dur + 1)}"
        car, loc = await lv.api.get("car_data", q), await lv.api.get("location", q)
        car, loc = [c for c in car if c["speed"] is not None], [p for p in loc if p["x"] or p["y"]]
        if len(car) < dur or len(loc) < dur:
            raise KeyError(lap)
        tc, tl = np.array([lv.ts(c["date"]) - a for c in car]), np.array([lv.ts(p["date"]) - a for p in loc])
        t = np.append(np.arange(0, dur, 0.2), dur)
        col = lambda k: np.array([c[k] or 0 for c in car], float)
        last = np.clip(np.searchsorted(tc, t, "right") - 1, 0, len(car) - 1)
        v = np.interp(t, tc, col("speed"))
        dist = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 7.2 * np.diff(t))]
        pos = lambda k: np.interp(t, tl, [p[k] / 10 for p in loc]).round(1).tolist()
        return {"t": t.round(3).tolist(), "d": dist.round(1).tolist(), "v": v.round(1).tolist(),
                "thr": np.interp(t, tc, np.minimum(col("throttle"), 100)).round().astype(int).tolist(),
                "brk": (col("brake")[last] > 0).astype(int).tolist(), "gear": col("n_gear")[last].astype(int).tolist(),
                "rpm": np.interp(t, tc, col("rpm")).round().astype(int).tolist(),
                # 10, 12 and 14 mean the DRS flap is open. 2026 cars do not report a wing state.
                "drs": (np.isin(col("drs")[last], (10, 12, 14))).astype(int).tolist(),
                "x": pos("x"), "y": pos("y"), "z": pos("z")}
    return await saved(f"t{key}-{number}-{lap}", make)
