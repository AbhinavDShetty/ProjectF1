"""Sectors, straight mode zones (2026) and DRS zones (to 2025) for every circuit with a measured lap.

    python scripts/build_zones.py           # uses the downloads in data/cache, fetching what is missing

Sector lengths and the 2026 points come from the FIA's own circuit maps ("Competition notes - circuit
map", fia.com). Those give places such as "70 m after T3", so corner positions come from MultiViewer.
A straight mode zone ends where the driver brakes, which is read
from the measured lap, or earlier where the map says so. DRS zones are
where the flap was open on the last fastest DRS lap there, from OpenF1. All values are metres from the line.
"""
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import CACHE  # noqa: E402
from scripts.build_laps import OUT, RAW, align, centre, get, web  # noqa: E402

STORE = CACHE / "zones"
# Sector 1 and 2 length, lap length (km); straight mode points; overtake detection and activation.
# T3+70 is 70 m after turn 3, T14e its entry, T14x its exit. <T9 means the map ends the zone before turn 9.
FIA = {
    "melbourne": (1.753, 1.413, 5.278, "T14+50 T2+20 T5+85 T8+35 T10+60", "T13+15 T14e"),
    "shanghai": (1.430, 1.569, 5.451, "T16+100 T4+60 T10+100 T13+60", "T16e T16+100"),
    "suzuka": (2.184, 2.526, 5.807, "T18x T14x<T15", "T17x T18"),
    "miami": (1.866, 1.730, 5.412, "T19x T8+165 T16+90", "T17+20 T18+10"),
    "montreal": (1.092, 1.396, 4.361, "T14+100 T7+50 T9+60 T11+30", "T13e T13+70"),
    "monaco": (1.051, 1.419, 3.337, "", "T16+80 T18+40"),
    "catalunya": (1.619, 1.765, 4.657, "T14+45 T3x-40 T5+90 T9+40", "T13 T14e"),
    "spielberg": (1.215, 1.697, 4.326, "T10+110 T1+110 T3+90 T8+10", "T10-50 T10+110"),
    "silverstone": (1.823, 2.464, 5.891, "T18+65<T1 T5+55 T7+155<T9 T14+65", "T17x T17+95"),
    "spa-francorchamps": (2.254, 2.820, 7.004, "T19+190 T1+140<T2 T4+60 T15+140<T16 T17+80", "T19e T19+130"),
    "hungaroring": (1.736, 1.542, 4.381, "T14+40 T1Ae+30 T3+50 T11+60", "T14e T14x-30"),
    "zandvoort": (1.483, 1.452, 4.259, "T14+20 T10+50", "T13-10 T14e+45"),
    "monza": (1.909, 1.823, 5.793, "T11+30 T3+70 T7+170 T10+130", "T11e T11"),
    "baku": (2.033, 2.025, 6.003, "T19+45 T2+110", "T16+90 T17-20"),
    "madring": (1.839, 2.049, 5.414, "T22+100 T3+40", "T22e T22+20"),
    "marina-bay": (1.639, 1.782, 4.927, "T19+30 T5+50 T9+70 T13+115 T15+70", "T17e T17+30"),
    "sepang": (1.435, 1.839, 5.543, "T15+65 T3+10 T8+65 T14+65", "T15x-45 T15x"),
    "austin": (1.658, 1.941, 5.513, "T20+120 T11+110", "T20+30 T20+120"),
    "mexico-city": (1.914, 1.494, 4.304, "T17+70 T3+150 T11+70", "T15 T17"),
    "interlagos": (1.236, 1.943, 4.309, "T14+40 T3+10", "T12+20 T13+30"),
    "las-vegas": (1.693, 1.735, 6.201, "T4+40 T12+110 T16+45<T17", "T16x T16+40"),
    "lusail": (2.073, 1.594, 5.419, "T16+40 T3+60 T10+70<T12 T15+70", "T16x T16+40"),
    "yas-marina": (1.203, 2.349, 5.281, "T16+70 T4-75 T5+90 T8e+70", "T16e T16+75"),
}
MV = {"bahrain": 63, "jeddah": 149, "melbourne": 10, "baku": 144, "miami": 151, "imola": 6, "monaco": 22, "catalunya": 15, "montreal": 23, "spielberg": 19, "silverstone": 2, "hungaroring": 4, "spa-francorchamps": 7, "zandvoort": 55, "monza": 39, "marina-bay": 61, "suzuka": 46, "lusail": 150, "austin": 9, "mexico-city": 65, "interlagos": 14, "las-vegas": 152, "yas-marina": 70, "shanghai": 49}
# Qualifying of the last DRS season at each circuit, in OpenF1.
DRS = {"melbourne": 9689, "shanghai": 9994, "suzuka": 10002, "bahrain": 10010, "jeddah": 10018, "miami": 10029, "imola": 9983, "monaco": 9975, "catalunya": 9967, "montreal": 9959, "spielberg": 9951, "silverstone": 9943, "spa-francorchamps": 9935, "hungaroring": 9924, "zandvoort": 9916, "monza": 9908, "baku": 9594, "marina-bay": 9892, "austin": 9884, "mexico-city": 9873, "interlagos": 9865, "las-vegas": 9640, "lusail": 9846, "yas-marina": 9835}


def held(name, make):
    f = STORE / f"{name}.json"
    if not f.exists():
        f.write_text(json.dumps(make()))
    return json.loads(f.read_text())


def drs(cid):
    """Share of the lap at which the flap opens and shuts, from the fastest lap of that qualifying."""
    def make():
        k = DRS[cid]
        for lap in sorted((x for x in get(f"laps?session_key={k}") if x["lap_duration"] and x["date_start"] and not x["is_pit_out_lap"]), key=lambda x: x["lap_duration"])[:25]:
            a, dur = datetime.fromisoformat(lap["date_start"]), lap["lap_duration"]
            f = lambda d: d.isoformat().replace("+00:00", "")
            car = get(f"car_data?session_key={k}&driver_number={lap['driver_number']}&date>={f(a - timedelta(seconds=1))}&date<={f(a + timedelta(seconds=dur + 1))}")
            t = np.array([(datetime.fromisoformat(x["date"]) - a).total_seconds() for x in car])
            if len(car) < dur * 3 or np.diff(t).max() > 1.6:
                continue
            g = np.arange(0, dur, 0.05)
            run = np.r_[0, np.cumsum(np.interp(g, t, [x["speed"] or 0 for x in car]))][:-1]
            on = np.array([x["drs"] in (10, 12, 14) for x in car])[np.clip(np.searchsorted(t, g, "right") - 1, 0, len(t) - 1)]
            e = np.flatnonzero(np.diff(np.r_[0, on.astype(int), 0]))
            return [[float(run[p] / run[-1]), float(run[min(q, len(run) - 1)] / run[-1])] for p, q in zip(e[::2], e[1::2]) if q - p > 30]
        return []
    return held(f"drs-{cid}", make) if cid in DRS else []


def joined(z, length):
    """Metres, with a zone cut in two by the line put back together."""
    z = [[round(a * length), round(b * length)] for a, b in z]
    if len(z) > 1 and z[0][0] < 30 and z[-1][1] > length - 60:
        z = [[z[-1][0], z[0][1]]] + z[1:-1]
    return z


def corners(cid, P, start, length):
    """Metres from the line of every numbered corner."""
    if cid not in MV:
        return {k: (v, 0) for k, v in HAND.get(cid, {}).items()}
    d = held(f"mv-{cid}", lambda: (web.get(f"https://api.multiviewer.app/api/v1/circuits/{MV[cid]}/2026", headers={"User-Agent": "Mozilla/5.0"}).json()))
    fine = P[:, 0] + 1j * P[:, 1]
    # Lay the corner marks on the map together with the car's path, as both use the same axes.
    loc = np.array(json.loads((RAW / f"{cid}.json").read_text())["loc"], float)
    xy = np.stack([loc[:, 1], -loc[:, 2]], 1) / 10
    w, err = align(xy, P)
    A = np.c_[xy[:, 0] + 1j * xy[:, 1], np.ones(len(xy))]
    (g, c), *_ = np.linalg.lstsq(A, w, rcond=None)
    out = {}
    for q in d["corners"]:
        z = (q["trackPosition"]["x"] - 1j * q["trackPosition"]["y"]) / 10 * g + c
        i = int(np.argmin(np.abs(fine - z)))
        out[f"{q['number']}{q.get('letter') or ''}"] = (round((i * length / len(P) - start) % length, 1), float(abs(fine[i] - z)))
    return out


# Not in MultiViewer: read off the FIA map against the bends of our own centre line.
HAND = {
    "sepang": {"1": 624, "2": 734, "3": 1034, "4": 1551, "5": 1907, "6": 2131, "7": 2527, "8": 2635, "9": 3123, "10": 3291, "11": 3471, "12": 3792, "13": 4010, "14": 4164, "15": 5100},
    "madring": {"1": 450, "2": 498, "3": 638, "4": 1326, "5": 1530, "5A": 1560, "6": 1586, "7": 1903, "8": 1967, "9": 2067, "10": 2231, "11": 2351, "12": 2747, "13": 3287, "14": 3470, "15": 3700, "16": 3907, "17": 3971, "18": 4190, "19": 4400, "20": 4751, "20A": 4791, "21": 4903, "22": 5195},
}


def bend(P, step):
    """One over the turn radius (m) along the centre line."""
    k = max(1, round(14 / step))
    a, b, c = np.roll(P, k, 0), P, np.roll(P, -k, 0)
    u, v = b - a, c - b
    ang = np.arctan2(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0], (u * v).sum(1))
    return np.abs(ang) / (k * step)


def place(spec, at, kk, start, length):
    m = re.fullmatch(r"T(\d+[AB]?)([ex]?)([+-]\d+)?", spec)
    s, step, n = at[m[1]][0], length / len(kk), len(kk)
    # On the FIA drawings "after" counts from where the corner ends and "before" from where it begins.
    side = m[2] or {"+": "x", "-": "e"}.get((m[3] or " ")[0])
    if side:
        i, d = round((s + start) / step), 1 if side == "x" else -1
        for j in range(round(240 / step)):
            if j * step > 12 and kk[(i + d * j) % n] < 1 / 330:
                break
        s += d * j * step
    return (s + int(m[3] or 0)) % length


def main():
    STORE.mkdir(exist_ok=True)
    out = {}
    for f in sorted(OUT.glob("*.json")):
        cid = f.stem
        lap = json.loads(f.read_text()).get("lap") if cid not in ("index", "zones") else None
        if not lap:
            continue
        P, length = centre(cid)
        s, t = np.array(lap["s"]), np.arange(len(lap["s"])) / 10
        brake, thr = np.array(lap["brk"]), np.array(lap["thr"])
        one = {"length": round(length, 1), "sm": None, "drs": joined(drs(cid), length), "marks": [], "corners": []}
        timed = [float(np.interp(x, t, s)) for x in np.cumsum(lap["sectors"])[:2]]
        at = corners(cid, P, lap["start"], length)
        one["corners"] = [[k, v[0]] for k, v in at.items()]
        note = ""
        if cid in FIA:
            s1, s2, full, zones, over = FIA[cid]
            note = "official minus timed sector ends %s" % [round(k / full * length - b) for k, b in zip((s1, s1 + s2), timed)]
            if at:
                kk, one["sm"] = bend(P, length / len(P)), []
                for spec in zones.split():
                    q, _, stop = spec.partition("<")
                    a = place(q, at, kk, lap["start"], length)
                    i = int(np.searchsorted(s, a))
                    # Past the line the zone runs on into the next lap.
                    flat, end = False, place(stop + "e", at, kk, lap["start"], length) if stop else None
                    for j in range(i, i + len(s)):
                        k = j % (len(s) - 1)
                        flat = flat or thr[k] > 95
                        # A tap of the brake shorter than 0.4 s, as in the bend of Abu Dhabi's second straight, is not the end.
                        hold = [(k + q) % (len(s) - 1) for q in range(4)]
                        slow = all(brake[q] for q in hold) or all(thr[q] < 40 for q in hold)
                        if flat and slow or end is not None and 0 <= (s[k] - end) % length < 60:
                            break
                    one["sm"].append([round(a), round(float(s[k])), q])
                one["marks"] = [[n, round(place(q, at, kk, lap["start"], length)), q] for n, q in zip(("Detection", "Activation"), over.split())]
        # Where the lap's own sector times put the lines. They match the FIA lengths within about 45 m, but for
        # Austin's second line (323 m) and Miami's (112 m), where the clock is the better witness.
        one["sectors"] = [round(x) for x in timed]
        one["start"] = round(lap["start"], 1)
        out[cid] = one
        print(cid, one["sectors"], note, "| sm", one["sm"], "| drs", one["drs"], "| corner error", round(max([v[1] for v in at.values()] or [0])), flush=True)
    (OUT / "zones.json").write_text(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
