"""Real session: 2026 Monaco qualifying, pole lap by Antonelli (number 12)."""
import pytest
from fastapi.testclient import TestClient

from app import main


@pytest.fixture(scope="module")
def api():
    with TestClient(main.app) as c:  # one event loop for the shared OpenF1 client
        yield c


def test_lap_is_complete(api):
    s = api.get("/api/telemetry/session/11295").json()
    ant = next(d for d in s["drivers"] if d["number"] == 12)
    best = min((x for x in ant["laps"] if x["t"]), key=lambda x: x["t"])
    assert best["t"] == 72.051 and abs(sum(best["s"]) - best["t"]) < 0.01
    t = api.get(f"/api/telemetry/lap/11295/12/{best['n']}").json()
    on = t.pop("on")  # from and to of every time the brake was used; all else has one value per moment
    assert 8 < len(on) < 20 and all(0 <= a < b <= best["t"] for a, b in on) and all(x[1] <= y[0] for x, y in zip(on, on[1:]))
    assert len({len(v) for v in t.values()}) == 1 and t["t"][-1] == best["t"]
    assert 3100 < t["d"][-1] < 3500  # Monaco is 3.337 km
    assert set(t["brk"]) == {0, 1} and max(t["gear"]) <= 8 and min(t["v"]) < 60 < 270 < max(t["v"])
    # The lap ends where it began.
    assert abs(t["x"][0] - t["x"][-1]) < 40 and abs(t["y"][0] - t["y"][-1]) < 40


def test_errors(api):
    assert api.get("/api/telemetry/lap/11295/12/999").status_code == 404
    assert api.get("/api/telemetry/events/2019").status_code == 404


def test_model_weights(api):
    f = {x["key"]: x for x in api.get("/api/model").json()["factors"]}
    assert f["grid"]["before"] is None and f["grid"]["after"] > 0
