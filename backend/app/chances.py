"""Win chances during a race.

A logit over the cars still running. Inputs: gap to the leader scaled by the laps left,
position, pre-race strength (which fades as the race runs) and pit stops already made.
Fitted on lap-by-lap data by scripts/build_live_model.py.
"""
import json

import numpy as np
from scipy.optimize import minimize

from .store import blob

NAMES = ["gap", "gap_late", "position", "strength", "stops"]


def features(gap, pos, strength, stops, left, total):
    """Arrays over running cars. left = laps still to go."""
    gap, pos = np.minimum(np.asarray(gap, float), 120), np.asarray(pos, float)
    s = np.asarray(strength, float)
    s = s - s.max()
    done = np.asarray(stops, float)
    return np.stack([
        -gap / np.sqrt(left + 2) / 5,
        -gap / (left + 1) / 5,
        -np.log(pos),
        s * np.sqrt(left / total),
        (done - done.mean()) * min(1.0, left / 12),
    ], 1)


def probs(X, w):
    s = X @ np.asarray(w)
    e = np.exp(s - s.max())
    return e / e.sum()


def chances(cars, left, total):
    """cars: [{gap, pos, strength, stops}] still running, any order. Returns (win, podium) lists."""
    m = blob("live_model.json")
    if not m or not cars:
        return None
    X = features([c["gap"] for c in cars], [c["pos"] for c in cars], [c["strength"] for c in cars], [c["stops"] for c in cars], left, total)
    p = probs(X, m["w"])
    if left <= 0:
        p = np.array([1.0 if c["pos"] == min(k["pos"] for k in cars) else 0.0 for c in cars])
        return p.tolist(), [1.0 if c["pos"] <= 3 else 0.0 for c in cars]
    from .predictor import simulate
    pod = simulate(X @ np.asarray(m["w"]), 4000)[:, :3].sum(1)
    return p.tolist(), pod.tolist()


def race_states(raw, strength):
    """Yield (features, winner index, laps left) at the end of each lap of a stored race."""
    from .live import ts
    start = {}
    for n, lap, t in raw["laps"]:
        start.setdefault(lap, {})[n] = ts(t)
    total = max(start)
    final = [n for n in start[total]]
    if not final:
        return
    # Order at the last line crossing we can see. Checked against the official winner by train().
    winner = min(final, key=lambda n: start[total][n])
    for lap in range(2, total):
        cars = [n for n in start.get(lap, {}) if raw["codes"].get(str(n)) in strength]
        if winner not in cars or len(cars) < 3:
            continue
        t0 = min(start[lap][n] for n in cars)
        gap = [start[lap][n] - t0 for n in cars]
        pos = np.argsort(np.argsort(gap)) + 1
        stops = [sum(1 for a, k, b in raw["stints"] if a == n and k > 1 and (b or 0) <= lap) for n in cars]
        left = total - lap + 1
        yield features(gap, pos, [strength[raw["codes"][str(n)]] for n in cars], stops, left, total), cars.index(winner), left, gap


def train(folder):
    from .predictor import FULL, fit, predictor, strength
    from .store import q
    st = predictor.ready()
    by_date = {s[0]["date"]: s for s in st["data"]}
    code = {r["id"]: r["abbreviation"] for r in q("select id, abbreviation from driver")}
    models, sets = {}, []
    for f in sorted(folder.glob("*.json")):
        raw = json.loads(f.read_text())
        s = by_date.get(raw["date"])
        if s is None:  # late local races cross midnight UTC
            near = [d for d in by_date if abs(np.datetime64(d) - np.datetime64(raw["date"])) <= np.timedelta64(1, "D")]
            s = by_date[near[0]] if near else None
        if s is None or not raw["laps"]:
            continue
        race, X, order, _ = s
        y = race["year"]
        if y not in models:  # strengths come from earlier seasons only
            models[y] = fit([d for d in st["data"] if d[0]["year"] < y], FULL)
        val = strength(models[y], X)[0]
        pace = {code[e["driver"]]: float(v) for e, v in zip(race["entries"], val)}
        rows = list(race_states(raw, pace))
        true = code[race["entries"][order[0]]["driver"]]
        n = {c: k for k, c in raw["codes"].items()}
        if rows and true in n:
            sets.append((y, race["round"], rows, true, raw))
    # Keep races where the car ahead at the last crossing is the official winner.
    good = []
    for y, r, rows, true, raw in sets:
        final = max(lap for _, lap, _ in raw["laps"])
        first = min((t, n) for n, lap, t in raw["laps"] if lap == final)[1]
        if raw["codes"].get(str(first)) == true:
            good.append((y, rows))

    def solve(data):
        packs = [(x, w, 1 / len(rows)) for _, rows in data for x, w, _, _ in rows]

        def nll(w):
            f, g = 2e-3 * w @ w, 4e-3 * w
            for x, i, k in packs:
                p = probs(x, w)
                f -= k * np.log(p[i] + 1e-12)
                g = g - k * (x[i] - p @ x)
            return f, g
        return minimize(nll, np.array([.5, .1, .5, .5, .1]), jac=True, method="L-BFGS-B").x

    test = max(y for y, _ in good)
    w = solve([d for d in good if d[0] < test])
    report = {}
    for lo, hi, label in ((0, .25, "first quarter"), (.25, .5, "second quarter"), (.5, .75, "third quarter"), (.75, 1, "last quarter")):
        ll, hit, lead, n = 0, 0, 0, 0
        for y, rows in good:
            if y != test:
                continue
            total = max(r[2] for r in rows) + 1
            for x, i, left, gap in rows:
                if lo <= 1 - left / total < hi:
                    p = probs(x, w)
                    ll -= np.log(p[i] + 1e-12)
                    hit += int(np.argmax(p)) == i
                    lead += int(np.argmin(gap)) == i
                    n += 1
        report[label] = {"log_loss": round(ll / n, 3), "favourite_wins": round(hit / n, 3), "leader_wins": round(lead / n, 3)}
    # Calibration on the held-out season: predicted chance against how often it came true.
    P = [(p, j == i) for y, rows in good if y == test for x, i, _, _ in rows for j, p in enumerate(probs(x, w))]
    cal = []
    for lo in (0.02, .1, .25, .5, .75, .9):
        hi = {.02: .1, .1: .25, .25: .5, .5: .75, .75: .9, .9: 1.01}[lo]
        b = [v for v in P if lo <= v[0] < hi]
        if b:
            cal.append([round(float(np.mean([v[0] for v in b])), 3), round(float(np.mean([v[1] for v in b])), 3), len(b)])
    return {"features": NAMES, "w": solve(good).round(4).tolist(), "races": len(good), "skipped": len(sets) - len(good),
            "test_season": test, "test": report, "calibration": cal}
