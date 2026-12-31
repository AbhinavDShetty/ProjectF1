"""Racing line and fastest real lap for every circuit with a 3D scene.

    python scripts/build_laps.py            # download what is missing, then write all
    python scripts/build_laps.py monaco     # fetch these again

For each circuit it takes the newest season with OpenF1 telemetry and that season's fastest lap
from any session. Speeds, gears, throttle and brakes are measured. The line across the road is
calculated (least curvature inside the track edges), as the map data has no exact kerb positions.
"""
import json
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter1d
from scipy.sparse import csr_matrix

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import CACHE, OPENF1, ROOT, USER_AGENT  # noqa: E402
from scripts.build_data import rows  # noqa: E402

RAW = CACHE / "fast"
SCENES = ROOT.parent / "frontend" / "public" / "scenes"
OUT = ROOT.parent / "frontend" / "public" / "laps"
web = httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=60)


def get(path):
    for wait in (5, 15, 30, 60):
        r = web.get(f"{OPENF1}/{path}")
        time.sleep(2.1)  # free tier: 30 requests a minute
        if r.status_code == 404:
            return []
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(wait)
            continue
        r.raise_for_status()
        return r.json()
    raise SystemExit("OpenF1 is rate-limiting us; run this again later, it resumes.")


ts = lambda s: datetime.fromisoformat(s)


def download(want):
    RAW.mkdir(exist_ok=True)
    now, names, by = time.strftime("%Y-%m-%dT%H:%M"), {}, {}
    races = rows("select date, circuit_id from race where year >= 2023")
    for year in range(time.gmtime().tm_year, 2022, -1):
        ss = [s for s in get(f"sessions?year={year}") if not s.get("is_cancelled") and s["date_end"] < now]
        for s in ss:
            if s["session_name"] == "Race":
                for r in races:
                    if abs((ts(r["date"]) - ts(s["date_start"][:10])).days) <= 1:
                        names[s["circuit_short_name"]] = r["circuit_id"]
        by[year] = ss
    for cid in want:
        for year, ss in by.items():
            ss = [s for s in ss if names.get(s["circuit_short_name"]) == cid]
            if ss and fetch(cid, year, ss):
                break
        else:
            print(f"{cid}: no telemetry", flush=True)


def fetch(cid, year, sessions):
    laps = []
    for s in sessions:
        laps += [(x["lap_duration"], s, x) for x in get(f"laps?session_key={s['session_key']}")
                 if x["lap_duration"] and x["date_start"] and not x["is_pit_out_lap"]]
    gone = {}
    for dur, s, lap in sorted(laps, key=lambda v: v[0])[:60]:
        k, n = s["session_key"], lap["driver_number"]
        if k not in gone:
            gone[k] = " ".join(m["message"] or "" for m in get(f"race_control?session_key={k}") if "DELETED" in (m["message"] or ""))
        if f"CAR {n} " in gone[k] and f"{int(dur // 60)}:{dur % 60:06.3f}" in gone[k]:
            continue  # track limits
        a = ts(lap["date_start"])
        f = lambda d: d.isoformat().replace("+00:00", "")
        q = f"session_key={k}&driver_number={n}&date>={f(a - timedelta(seconds=1))}&date<={f(a + timedelta(seconds=dur + 1))}"
        car, loc = get("car_data?" + q), get("location?" + q)
        if len(car) < dur * 2 or len(loc) < dur * 2:
            continue
        # Some timing rows are not whole laps, so the wheels must have covered the circuit.
        tc = [(ts(x["date"]) - a).total_seconds() for x in car]
        grid = np.arange(0, dur, 0.1)
        ran = np.interp(grid, tc, [x["speed"] or 0 for x in car]).sum() / 36
        full = json.loads((OUT / f"{cid}.json").read_text())["length"] if (OUT / f"{cid}.json").exists() else centre(cid)[1]
        if not 0.95 < ran / full < 1.05:
            continue
        # The feed sometimes freezes and then jumps. No F1 car sheds more than about 6 g.
        v = np.interp(np.arange(0, dur, 0.25), tc, [x["speed"] or 0 for x in car]) / 3.6
        if np.abs(np.diff(v)).max() / 0.25 > 65:
            continue
        who = next(iter(get(f"drivers?session_key={k}&driver_number={n}")), {})
        stint = [x for x in get(f"stints?session_key={k}&driver_number={n}") if x["lap_start"] <= lap["lap_number"] <= (x["lap_end"] or 999)]
        (RAW / f"{cid}.json").write_text(json.dumps({
            "year": year, "session": s["session_name"], "date": s["date_start"][:10], "key": k, "lap": lap, "driver": who,
            "tyre": stint[0]["compound"] if stint else None,
            "car": [[(ts(x["date"]) - a).total_seconds(), x["speed"], x["n_gear"], x["throttle"], x["brake"], x["rpm"]] for x in car],
            "loc": [[(ts(x["date"]) - a).total_seconds(), x["x"], x["y"], x["z"]] for x in loc]}))
        print(f"{cid}: {year} {s['session_name']} {who.get('name_acronym')} {dur}", flush=True)
        return True
    return False


# ---------------------------------------------------------------- geometry
def centre(cid):
    """Centre line every 4 m or so, as x east, z south."""
    p = np.array(json.loads((SCENES / f"{cid}.json").read_text())["track"])[:, [0, 2]]
    q = np.vstack([p, p[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(q, axis=0).T))]
    c = CubicSpline(d, q, bc_type="periodic")
    n = int(d[-1] / 4)
    return c(np.linspace(0, d[-1], n, endpoint=False)), d[-1]


def racing_line(P, half):
    """Sideways offset at each point that bends the path least, staying inside the road."""
    n = len(P) // 2
    p = P[::2][:n]
    t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
    t /= np.hypot(*t.T)[:, None]
    nor = np.stack([-t[:, 1], t[:, 0]], 1)
    i = np.arange(n)
    D = csr_matrix((np.r_[np.ones(n), -2 * np.ones(n), np.ones(n)], (np.r_[i, i, i], np.r_[(i - 1) % n, i, (i + 1) % n])), (n, n))
    A = np.vstack([D.multiply(nor[:, :1]).toarray(), D.multiply(nor[:, 1:]).toarray(), np.eye(n) * 0.004])
    b = -np.r_[D @ p[:, 0], D @ p[:, 1], np.zeros(n)]
    # Least squares inside limits, by ADMM: one matrix inverse, then cheap steps.
    Q, q, rho = A.T @ A, A.T @ b, 4e-4
    inv = np.linalg.inv(Q + rho * np.eye(n))
    z, u = np.zeros(n), np.zeros(n)
    for _ in range(6000):
        x = inv @ (q + rho * (z - u))
        old, z = z, np.clip(x + u, -half, half)
        u += x - z
        if np.abs(x - z).max() < 0.02 and np.abs(z - old).max() < 1e-3:
            break
    o = z
    o = gaussian_filter1d(o, 1.2, mode="wrap")
    return np.interp(np.arange(len(P)) / 2, np.arange(n + 1), np.r_[o, o[0]])


def align(loc, P):
    """Rotate, scale and shift the car's measured path onto the map. Returns (path, error in m)."""
    N = 512

    def even(q):
        q = np.vstack([q, q[:1]])
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(q, axis=0).T))]
        u = np.linspace(0, d[-1], N, endpoint=False)
        return np.interp(u, d, q[:, 0]) + 1j * np.interp(u, d, q[:, 1])
    m, c = even(P), even(loc)
    m0, c0 = m.mean(), c.mean()
    # Best cyclic shift by correlation: the start line on the map need not match the real one.
    r = np.fft.ifft(np.fft.fft(m - m0) * np.conj(np.fft.fft(c - c0)))
    k = np.argmax(np.abs(r))
    z = loc[:, 0] + 1j * loc[:, 1]
    g = r[k] / np.sum(np.abs(c - c0) ** 2)
    w = (z - c0) * g + m0
    fine = P[:, 0] + 1j * P[:, 1]
    for _ in range(15):
        near = fine[np.argmin(np.abs(w[:, None] - fine[None]), 1)]
        g = np.vdot(w - w.mean(), near - near.mean()) / np.sum(np.abs(w - w.mean()) ** 2)
        w = (w - w.mean()) * g + near.mean()
    err = np.median(np.min(np.abs(w[:, None] - fine[None]), 1))
    return w, float(err)


def settle(out, P):
    """Position fixes arrive a little late, so the car slowed after each corner. Slide the lap until its slow points sit in the bends."""
    lap, n = out["lap"], len(P)
    t = np.roll(P, -1, 0) - np.roll(P, 1, 0)
    q = P + np.stack([-t[:, 1], t[:, 0]], 1) / np.hypot(*t.T)[:, None] * np.array(out["line"])[:, None]
    e = np.roll(q, -1, 0) - q
    turn = np.angle(np.exp(1j * np.diff(np.r_[a := np.arctan2(e[:, 1], e[:, 0]), a[0]])))
    bend = np.abs(gaussian_filter1d(turn, 2, mode="wrap"))
    v, step = gaussian_filter1d(np.array(lap["v"], float), 3), out["length"] / n
    at, w = (lap["start"] + np.array(lap["s"])) / step, np.arange(-20, 21)
    off = [w[bend[(int(at[i]) + w) % n].argmax()] * step for i in range(12, len(v) - 12) if v[i] == v[i - 12:i + 13].min() and v[i] < 230]
    move = float(np.clip(np.median(off), -90, 90)) if len(off) >= 4 else 0.0
    lap["start"] = round((lap["start"] + move) % out["length"], 1)
    return move


def process(cid, street):
    P, length = centre(cid)
    half = 5.0 if street else 6.5
    out = {"length": round(length, 1), "half": half, "line": racing_line(P, half - 1.1).round(2).tolist(), "lap": None}
    f = RAW / f"{cid}.json"
    if not f.exists():
        return out, "line only"
    raw = json.loads(f.read_text())
    loc, car = np.array(raw["loc"], float), np.array(raw["car"], float)
    dur = raw["lap"]["lap_duration"]
    xy = np.stack([loc[:, 1], -loc[:, 2]], 1) / 10  # tenths of a metre, y north
    inside = (loc[:, 0] >= 0) & (loc[:, 0] <= dur)
    w, err = align(xy[inside], P)
    fine = P[:, 0] + 1j * P[:, 1]
    # Where along the map the car was at each position fix, moving forward only.
    n, step = len(P), length / len(P)
    j = int(np.argmin(np.abs(fine - w[0])))
    prog, u = [], float(j)
    for q in w:
        k = np.arange(int(u) - 3, int(u) + 60)
        d = np.abs(fine[k % n] - q)
        u = max(u, float(k[np.argmin(d)]))
        prog.append(u * step)
    prog, tl = np.array(prog), loc[inside, 0]
    t = np.arange(0, dur + 0.05, 0.1)
    v = np.interp(t, car[:, 0], car[:, 1]) / 3.6
    run = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 2 * 0.1)]
    # Wheel speed gives smooth motion, position fixes stop it drifting.
    gap = np.interp(t, tl, prog) - prog[0] - run * length / run[-1]
    gap = gaussian_filter1d(gap, 12)
    gap -= np.interp(t, [0, t[-1]], [gap[0], gap[-1]])
    s = np.maximum.accumulate(run * length / run[-1] + gap)
    hold = lambda c: car[np.clip(np.searchsorted(car[:, 0], t, "right") - 1, 0, len(car) - 1), c]
    lap, who = raw["lap"], raw["driver"]
    out["lap"] = {
        "time": dur, "sectors": [lap["duration_sector_1"], lap["duration_sector_2"], lap["duration_sector_3"]], "trap": lap.get("st_speed"),
        "year": raw["year"], "session": raw["session"], "date": raw["date"], "tyre": raw["tyre"],
        "code": who.get("name_acronym"), "name": (who.get("full_name") or "").title(), "number": lap["driver_number"], "team": who.get("team_name"),
        "color": "#" + (who.get("team_colour") or "ff3120"), "start": round(prog[0] % length, 1),
        "s": s.round(1).tolist(), "v": (v * 3.6).round().astype(int).tolist(), "gear": hold(2).astype(int).tolist(),
        "thr": np.interp(t, car[:, 0], np.minimum(car[:, 3], 100)).round().astype(int).tolist(),
        "brk": (hold(4) > 0).astype(int).tolist(), "rpm": np.interp(t, car[:, 0], car[:, 5]).round().astype(int).tolist()}
    settle(out, P)
    return out, f"{raw['year']} {raw['session']} {who.get('name_acronym')} {dur}, map fit {err:.1f} m, wheel distance {run[-1] / length:.3f} of map"


MASS = 775  # kg: 768 kg minimum plus a little fuel


def index():
    """One line of numbers per measured lap, for the circuit comparison and the gear chart."""
    out = []
    for f in sorted(OUT.glob("*.json")):
        d = json.loads(f.read_text()) if f.stem != "index" else {}
        L = d.get("lap")
        if not L:
            continue
        v, s, thr, brk, gear = (np.array(L[k], float) for k in ("v", "s", "thr", "brk", "gear"))
        ms = gaussian_filter1d(v / 3.6, 2)
        acc = np.gradient(ms, 0.1)
        # Kinetic energy shed while slowing, limited to what a 350 kW motor can take back each moment.
        shed = np.where(acc < -1, -acc * ms * MASS / 1000, 0)
        out.append({
            "id": f.stem, "year": L["year"], "code": L["code"], "time": L["time"], "length": round(d["length"]), "avg": round(d["length"] / L["time"] * 3.6, 1),
            "top": round(float(v.max())), "low": round(float(v.min())), "full": round(float((thr > 97).mean()), 3), "brake": round(float((brk > 0).mean()), 3),
            "shifts": int((np.diff(gear) != 0).sum()), "stop": round(float(-acc.min() / 9.81), 1),
            "shed": round(float(shed.sum() * 0.1 / 1000), 2), "caught": round(float(np.minimum(shed, 350).sum() * 0.1 / 1000), 2)})
    (OUT / "index.json").write_text(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    ids = json.loads((SCENES / "index.json").read_text())
    want = sys.argv[1:] or [c for c in ids if not (RAW / f"{c}.json").exists()]
    kind = {r["id"]: r["type"] for r in rows("select id, type from circuit")}
    if want:
        download(want)
    OUT.mkdir(parents=True, exist_ok=True)
    for cid in ids:
        out, note = process(cid, kind.get(cid) == "STREET")
        (OUT / f"{cid}.json").write_text(json.dumps(out, separators=(",", ":")))
        print(f"{cid}: {note}", flush=True)
    index()
