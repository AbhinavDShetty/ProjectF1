"""Race prediction: a Plackett-Luce ranking model on recent form.

Each driver gets a strength = weights . features. The chance of a finishing order is
the product, position by position, of exp(strength) over everyone still unplaced.
The weights are fitted on past races, so the model says how much each factor matters,
and every prediction splits cleanly into per-factor contributions.
"""
import hashlib
import pickle
import datetime as dt
import threading
import time
from collections import defaultdict, deque

import numpy as np
from scipy.optimize import minimize

from . import store
from .config import CACHE, WET_MM
from .store import blob, lineage, q

FIRST_SEASON = 2014
DNF_POS = 17.0  # a retirement counts as a poor result, not a last place
FITTED = CACHE / "fitted.pkl"
FORM_HALF_LIFE = 5  # races after which a result counts half as much
POINTS = dict(zip(range(1, 11), (25, 18, 15, 12, 10, 8, 6, 4, 2, 1)))

# name, label shown to users, whether it needs a known grid
FEATURES = [
    ("driver_form", "Recent form", False),
    ("team_form", "Team form", False),
    ("driver_quali", "Driver qualifying", False),
    ("team_quali", "Car one-lap pace", False),
    ("teammate", "Edge over team-mate", False),
    ("track", "Record at this track", False),
    ("reliability", "Reliability", False),
    ("rookie", "Inexperience", False),
    ("grid", "Starting grid", True),
]
BASE = [i for i, f in enumerate(FEATURES) if not f[2]]
FULL = list(range(len(FEATURES)))


def ewm(vals, half_life):
    """Average with the newest value weighted most. None when there is no history."""
    if not vals:
        return None
    w = 0.5 ** (np.arange(len(vals))[::-1] / half_life)
    return float(np.dot(w, vals) / w.sum())


class History:
    """Everything known before a given race. Races must be added in date order."""

    def __init__(self):
        self.fin = defaultdict(lambda: deque(maxlen=12))
        self.qua = defaultdict(lambda: deque(maxlen=12))
        self.dnf = defaultdict(lambda: deque(maxlen=20))
        self.tfin = defaultdict(lambda: deque(maxlen=16))
        self.tqua = defaultdict(lambda: deque(maxlen=16))
        self.mate = defaultdict(lambda: deque(maxlen=12))
        self.track = defaultdict(lambda: deque(maxlen=5))
        self.starts = defaultdict(int)
        self.form = defaultdict(lambda: deque(maxlen=30))
        self.wet = defaultdict(lambda: deque(maxlen=12))

    def add(self, race):
        teams = defaultdict(list)
        for e in race["entries"]:
            d, t = e["driver"], lineage(e["constructor"])
            pos = e["pos"] if e["pos"] else DNF_POS
            self.fin[d].append(pos)
            self.tfin[t].append(pos)
            self.dnf[d].append(0.0 if e["pos"] else 1.0)
            if e["quali"]:
                self.qua[d].append(e["quali"])
                self.tqua[t].append(e["quali"])
            usual = ewm(list(self.fin[d])[:-1], 3)
            if race.get("rain", 0) >= WET_MM and usual is not None:
                self.wet[d].append(usual - pos)  # places better than usual in the rain
            self.form[d].append(POINTS.get(e["pos"], 0))
            self.starts[d] += 1
            # Finish relative to the rest of the field that day, so that a track record
            # reflects the circuit and not how good the car was that year.
            self.track[(d, race["circuit"])].append(pos - (ewm(list(self.fin[d])[:-1], 3) or pos))
            teams[t].append((d, pos))
        for pair in teams.values():
            if len(pair) == 2:
                (a, pa), (b, pb) = pair
                self.mate[a].append(np.sign(pb - pa))
                self.mate[b].append(np.sign(pa - pb))

    def wet_skill(self, d):
        w = self.wet[d]
        return sum(w) / (len(w) + 4) / 5

    def features(self, entries, circuit, with_grid):
        n = len(entries)
        X = np.zeros((n, len(FEATURES)))
        for i, e in enumerate(entries):
            d, t = e["driver"], lineage(e["constructor"])
            tf = ewm(list(self.tfin[t]), 6)
            tq = ewm(list(self.tqua[t]), 6)
            tf = 14.0 if tf is None else tf
            tq = 15.0 if tq is None else tq
            qf = ewm(list(self.qua[d]), 3)
            tr = self.track[(d, circuit)]
            X[i] = [
                # Points per race, newest results counting most. Carries over the winter.
                np.sqrt((ewm(list(self.form[d]), FORM_HALF_LIFE) or 0) / 25),
                -tf,
                -(tq + 1 if qf is None else qf),
                -tq,
                sum(self.mate[d]) / (len(self.mate[d]) + 4),
                -sum(tr) / (len(tr) + 2),
                -(sum(self.dnf[d]) + 1) / (len(self.dnf[d]) + 10),
                -float(self.starts[d] < 10),
                -np.log(e["grid"] or n) if with_grid else 0.0,
            ]
        return X


def load_races():
    """F1DB results, with FastF1 filling in any race F1DB does not have yet."""
    sql = """
      select r.id, r.year, r.round, r.date, r.circuit_id circuit, x.driver_id driver,
             x.constructor_id constructor, x.position_number pos, x.race_points points,
             x.race_grid_position_number grid, x.race_qualification_position_number quali, x.position_text ptext
      from race r join race_data x on x.race_id = r.id and x.type = 'RACE_RESULT'
      where r.year >= ? order by r.date, x.position_display_order"""
    races = {}
    for r in q(sql, FIRST_SEASON):
        if r["ptext"] in ("DNS", "DNQ", "DNPQ", "EX", "WD"):
            continue
        k = (r["year"], r["round"])
        race = races.setdefault(k, {"year": k[0], "round": k[1], "date": r["date"], "circuit": r["circuit"], "entries": []})
        race["entries"].append({f: r[f] for f in ("driver", "constructor", "pos", "points", "grid", "quali")})
    today = dt.date.today().isoformat()
    added = []
    for year, s in store.seasons().items():
        past = [c for c in s["races"] if c["date"] <= today]
        if all((int(year), int(c["round"])) in races for c in past):
            continue
        res = store.fastf1_results(int(year), "race")
        quali = store.fastf1_results(int(year), "qualifying")
        for c in past:
            k = (int(year), int(c["round"]))
            if k in races or k[1] not in res:
                continue
            qpos = {e["driver"]: e["pos"] for e in quali.get(k[1], [])}
            races[k] = {"year": k[0], "round": k[1], "date": c["date"], "circuit": c["circuitId"], "entries": [
                {**e, "points": POINTS.get(e["pos"], 0), "quali": qpos.get(e["driver"])} for e in res[k[1]]]}
            added.append(k)
    rain = blob("weather.json").get("races", {})
    for k, r in races.items():
        r["rain"] = rain.get(f"{k[0]}-{k[1]}", 0)
    return sorted(races.values(), key=lambda r: r["date"]), added


def samples(races):
    """(race, features before the race, finishing order as row indexes)."""
    h, out = History(), []
    for race in races:
        ent = race["entries"]
        X = h.features(ent, race["circuit"], True)
        order = sorted((i for i, e in enumerate(ent) if e["pos"]), key=lambda i: ent[i]["pos"])
        out.append((race, X, order[:10], np.array([h.wet_skill(e["driver"]) for e in ent])))
        h.add(race)
    return out, h


def fit(data, cols, l2=2.0):
    """Maximum likelihood on the top ten of each race. Recent seasons count more."""
    data = [s for s in data if s[0]["year"] > FIRST_SEASON and len(s[2]) >= 5]
    allx = np.vstack([s[1][:, cols] for s in data])
    mu, sd = allx.mean(0), allx.std(0) + 1e-9
    newest = data[-1][0]["year"]
    N, K = max(len(s[1]) for s in data), 10
    R = len(data)
    X = np.zeros((R, N, len(cols)))
    alive = np.zeros((R, K, N), bool)
    pick = np.zeros((R, K), int)
    use = np.zeros((R, K))
    for r, (race, x, order, _) in enumerate(data):
        n = len(x)
        X[r, :n] = (x[:, cols] - mu) / sd
        left = np.zeros(N, bool)
        left[:n] = True
        for k, i in enumerate(order):
            alive[r, k] = left
            pick[r, k] = i
            use[r, k] = 0.85 ** (newest - race["year"])
            left[i] = False
    Xp = np.take_along_axis(X, pick[:, :, None], 1)

    def nll(w):
        s = X @ w
        m = np.where(alive, s[:, None, :], -np.inf)
        top = m.max(2, keepdims=True, initial=-1e9)
        e = np.exp(np.clip(m - top, -700, 0)) * alive
        z = e.sum(2, keepdims=True)
        z[z == 0] = 1
        lp = np.take_along_axis(s, pick, 1) - np.log(z[:, :, 0]) - top[:, :, 0]
        diff = Xp - np.einsum("rkn,rnf->rkf", e / z, X)
        return -(use * lp * (use > 0)).sum() + l2 * w @ w, -np.einsum("rk,rkf->f", use, diff) + 2 * l2 * w

    w = minimize(nll, np.zeros(len(cols)), jac=True, method="L-BFGS-B").x
    return {"w": w, "mu": mu, "sd": sd, "cols": cols}


def strength(model, X):
    Z = (X[:, model["cols"]] - model["mu"]) / model["sd"]
    parts = (Z - Z.mean(0)) * model["w"]
    return parts.sum(1), parts


def order_loss(s, order):
    """Negative log likelihood of a top ten."""
    left, out = np.ones(len(s), bool), 0.0
    for i in order:
        top = s[left].max()
        out += np.log(np.exp(s[left] - top).sum()) + top - s[i]
        left[i] = False
    return out


def fit_wet(data, model):
    """How rain changes the order: (spread, skill). Wet races are few, so stay near 'no change'."""
    wet = [(strength(model, X)[0], w, o) for r, X, o, w in data if r.get("rain", 0) >= WET_MM and len(o) >= 5]
    if len(wet) < 8:
        return 1.0, 0.0

    def loss(v):
        return sum(order_loss(v[0] * s + v[1] * w, o) for s, w, o in wet) + 20 * (v[0] - 1) ** 2 + 2 * v[1] ** 2
    a, b = minimize(loss, [1.0, 0.0], method="Nelder-Mead").x
    return float(a), float(b)


def win_probs(s):
    e = np.exp(s - s.max())
    return e / e.sum()


def simulate(s, n=20000, seed=7):
    """Sample finishing orders (Gumbel trick = exact Plackett-Luce sampling)."""
    g = np.random.default_rng(seed).gumbel(size=(n, len(s)))
    rank = np.argsort(np.argsort(-(s + g), axis=1), axis=1)
    return np.stack([(rank == k).mean(0) for k in range(len(s))], axis=1)  # driver x position


def backtest(data, years):
    """Predict each season using only a model fitted on the seasons before it."""
    out = []
    for year in years:
        past = [s for s in data if s[0]["year"] < year]
        test = [s for s in data if s[0]["year"] == year and len(s[2]) >= 3]
        if not test:
            continue
        row = {"year": year, "races": len(test)}
        for name, cols in (("before_quali", BASE), ("after_quali", FULL)):
            m = fit(past, cols)
            win = top3 = pod = 0
            ll = []
            for race, X, order, _ in test:
                s, _ = strength(m, X)
                p, rank = win_probs(s), list(np.argsort(-s))
                win += rank[0] == order[0]
                top3 += order[0] in rank[:3]
                pod += len(set(rank[:3]) & set(order[:3]))
                ll.append(-np.log(p[order[0]]))
            n = len(test)
            row[name] = {"winner": win / n, "winner_in_top3": top3 / n, "podium": pod / (3 * n), "log_loss": float(np.mean(ll))}
        pole = lead = 0
        points = defaultdict(float)
        for race, X, order, _ in test:
            ent = race["entries"]
            pole += ent[order[0]]["grid"] == 1
            lead += bool(points) and max(points, key=points.get) == ent[order[0]]["driver"]
            for e in ent:
                points[e["driver"]] += e["points"] or 0
        row["baseline"] = {"pole": pole / len(test), "points_leader": lead / len(test)}
        out.append(row)
    return out


class Predictor:
    def __init__(self):
        self.lock = threading.Lock()
        self.at = 0
        self.state = None

    def _train(self):
        races, added = load_races()
        data, hist = samples(races)
        # Fitting is the slow part, so keep it on disk and redo it only when the data changes.
        self.key = hashlib.sha256(repr((FEATURES, [r["rain"] for r, *_ in data])).encode()
                                  + b"".join(X.tobytes() + repr(list(o)).encode() + w.tobytes() for _, X, o, w in data)).hexdigest()
        old = self._saved()
        if old.get("key") == self.key:
            base, full = old["base"], old["full"]
        else:
            base, full, old = fit(data, BASE), fit(data, FULL), {}
            base["wet"], full["wet"] = fit_wet(data, base), fit_wet(data, full)
        self.state = {
            "races": races, "hist": hist, "data": data, "added": added, "base": base, "full": full,
            "backtest": old.get("backtest"),
        }
        if not old:
            self._save()
        self.at = time.time()

    @staticmethod
    def _saved():
        try:
            return pickle.loads(FITTED.read_bytes())
        except (OSError, EOFError, pickle.UnpicklingError):
            return {}

    def _save(self):
        tmp = FITTED.with_suffix(".tmp")
        tmp.write_bytes(pickle.dumps({"key": self.key, **{k: self.state[k] for k in ("base", "full", "backtest")}}))
        tmp.replace(FITTED)

    def ready(self, max_age=3600):
        with self.lock:
            if not self.state or time.time() - self.at > max_age:
                self._train()
            return self.state

    def accuracy(self):
        st = self.ready()
        with self.lock:
            if st["backtest"] is None:
                last = st["races"][-1]["year"]
                st["backtest"] = backtest(st["data"], range(last - 3, last + 1))
                self._save()
            return st["backtest"]

    def strengths_before(self, year, rnd):
        """Pre-race strengths for a finished race, from a model that had not seen it: {driver: strength}."""
        st = self.ready()
        k = next((i for i, s in enumerate(st["data"]) if (s[0]["year"], s[0]["round"]) == (year, rnd)), None)
        if not k:
            return {}
        race, X = st["data"][k][:2]
        s = strength(fit(st["data"][:k], FULL), X)[0]
        return {e["driver"]: float(v) for e, v in zip(race["entries"], s)}

    def predict(self, race, lineup, grid=None, rain=0.0):
        """race: seasons.json entry. grid: {driver: position} once qualifying is done. rain: chance of a wet race."""
        st = self.ready()
        entries = [{"driver": d["driver"], "constructor": d["constructor"], "grid": (grid or {}).get(d["driver"])} for d in lineup]
        with self.lock:
            X = st["hist"].features(entries, race["circuitId"], bool(grid))
            skill = np.array([st["hist"].wet_skill(e["driver"]) for e in entries])
        model = st["full"] if grid else st["base"]
        s, parts = strength(model, X)
        a, b = model["wet"]
        dry, wet = simulate(s), simulate(a * s + b * skill, seed=8)
        P = (1 - rain) * dry + rain * wet
        pos = np.arange(1, len(s) + 1)
        out = []
        for i in np.argsort(-P[:, 0]):
            out.append({
                **entries[i],
                "win": float(P[i, 0]), "podium": float(P[i, :3].sum()), "points": float(P[i, :10].sum()),
                "expected": float(P[i] @ pos), "dryWin": float(dry[i, 0]), "wetWin": float(wet[i, 0]),
                "strength": float(s[i]), "trend": self.trend(st["hist"], entries[i]["driver"]),
                "dist": [round(float(v), 4) for v in P[i]],
                "factors": [{"key": FEATURES[c][0], "label": FEATURES[c][1], "value": round(float(parts[i, j]), 3)}
                            for j, c in enumerate(model["cols"])],
                "recent": [int(v) if v != DNF_POS else None for v in list(st["hist"].fin[entries[i]["driver"]])[-5:]],
            })
        return out

    @staticmethod
    def trend(hist, d):
        """Average points in the last three races minus the five before them."""
        v = list(hist.form[d])
        return round(float(np.mean(v[-3:]) - np.mean(v[-8:-3])), 1) if len(v) >= 6 else None


predictor = Predictor()
