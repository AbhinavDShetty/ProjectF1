import numpy as np

from app import predictor as p
from app import store


def state():
    return p.predictor.ready()


def test_probabilities_add_up():
    s = store.seasons()["2027"]
    out = p.predictor.predict(s["races"][0], s["lineup"])
    assert len(out) == 22
    assert abs(sum(d["win"] for d in out) - 1) < 1e-6
    assert abs(sum(d["podium"] for d in out) - 3) < 1e-6
    for d in out:
        assert abs(sum(d["dist"]) - 1) < 0.01


def test_simulation_matches_exact_win_probability():
    s = np.array([1.5, 0.7, 0.0, -1.0])
    assert np.allclose(p.simulate(s, 200_000)[:, 0], p.win_probs(s), atol=0.005)


def test_gradient_is_correct():
    data = state()["data"][-40:]
    seen = {}
    real = p.minimize

    def spy(f, x0, **k):
        w = np.linspace(-0.5, 0.5, len(x0))
        _, g = f(w)
        num = [(f(w + e)[0] - f(w - e)[0]) / 2e-5 for e in np.eye(len(w)) * 1e-5]
        seen["ok"] = np.allclose(g, num, rtol=1e-3, atol=1e-2)
        return real(f, x0, **k)
    p.minimize = spy
    try:
        p.fit(data, p.FULL)
    finally:
        p.minimize = real
    assert seen["ok"]


def test_features_never_see_the_race_being_predicted():
    races = state()["races"]
    a, _ = p.samples(races[:100])
    changed = [dict(r) for r in races[:100]]
    changed[99] = {**changed[99], "entries": [{**e, "pos": None, "points": 0} for e in changed[99]["entries"]]}
    b, _ = p.samples(changed)
    assert np.array_equal(a[99][1], b[99][1])


def test_better_grid_helps():
    s = store.seasons()["2027"]
    ids = [d["driver"] for d in s["lineup"]]
    first = {d: i + 1 for i, d in enumerate(ids)}
    last = {**first, ids[0]: 22, ids[-1]: 1}
    win = lambda g: next(d["win"] for d in p.predictor.predict(s["races"][0], s["lineup"], g) if d["driver"] == ids[0])
    assert win(first) > win(last)


def test_beats_guessing():
    for r in p.predictor.accuracy():
        assert r["after_quali"]["log_loss"] < np.log(20)
        assert r["after_quali"]["log_loss"] < r["before_quali"]["log_loss"]
