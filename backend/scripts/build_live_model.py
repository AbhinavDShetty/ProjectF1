"""Fit the in-race win model on every lap of every race OpenF1 has (2023 on).

    python scripts/build_live_model.py          # download what is missing, then fit
"""
import json
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import CACHE, DATA, OPENF1, USER_AGENT  # noqa: E402

RAW = CACHE / "laps"
web = httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=60)


def get(path):
    for wait in (5, 15, 30, 60):
        r = web.get(f"{OPENF1}/{path}")
        time.sleep(2.1)  # free tier: 30 requests a minute
        if r.status_code == 404:
            return []
        if r.status_code == 429:
            time.sleep(wait)
            continue
        r.raise_for_status()
        return r.json()
    raise SystemExit("OpenF1 is rate-limiting us; run this again later.")


def download():
    RAW.mkdir(exist_ok=True)
    for year in range(2023, time.gmtime().tm_year + 1):
        for s in get(f"sessions?year={year}&session_name=Race"):
            f = RAW / f"{s['session_key']}.json"
            if f.exists() or s.get("is_cancelled") or s["date_end"][:10] >= time.strftime("%Y-%m-%d"):
                continue
            k = f"session_key={s['session_key']}"
            laps = [[x["driver_number"], x["lap_number"], x["date_start"]] for x in get("laps?" + k) if x["date_start"]]
            stints = [[x["driver_number"], x["stint_number"], x["lap_start"]] for x in get("stints?" + k)]
            codes = {x["driver_number"]: x["name_acronym"] for x in get("drivers?" + k)}
            f.write_text(json.dumps({"date": s["date_start"][:10], "year": year, "laps": laps, "stints": stints, "codes": codes}))
            print(year, s["circuit_short_name"], len(laps), flush=True)


if __name__ == "__main__":
    download()
    from app.chances import train
    model = train(RAW)
    (DATA / "live_model.json").write_text(json.dumps(model, indent=1))
    print(json.dumps(model, indent=1))
