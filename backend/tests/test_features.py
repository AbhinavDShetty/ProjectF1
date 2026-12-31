"""Podium game, in-race win chances, rain and the calendar feed."""
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import game, main
from app import predictor as p
from app.chances import chances


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setattr(game, "DATA", tmp_path)
    monkeypatch.setattr(game, "db", game.DB())
    monkeypatch.setattr(game.db, "pg", False)
    game._joins.clear()
    return TestClient(main.app)  # without "with", so the live poller stays off


def test_scoring():
    pod = ["a", "b", "c"]
    assert [game.score(x, pod) for x in (["a", "b", "c"], ["a", "c", "b"], ["b", "a", "x"], ["x", "y", "z"])] == [40, 20, 10, 0]


def test_join_pick_and_deadline(api, monkeypatch):
    me = api.post("/api/game/join", json={"name": "Test One"}).json()
    head = {"X-Player": me["token"]}
    assert api.post("/api/game/join", json={"name": "test one"}).status_code == 400
    assert api.post("/api/game/join", json={"name": "<script>"}).status_code == 400
    assert api.post("/api/game/picks", json={"picks": ["a", "b", "c"]}).status_code == 401
    g = api.get("/api/game", headers=head).json()
    assert g["me"]["name"] == "Test One" and g["model"] is None and "token" not in json.dumps(g)
    ids = [d["id"] for d in g["drivers"]][:3]
    assert api.post("/api/game/picks", json={"picks": [ids[0]] * 3}, headers=head).status_code == 400
    assert api.post("/api/game/picks", json={"picks": ids}, headers=head).status_code == 200
    g = api.get("/api/game", headers=head).json()
    assert g["pick"] == ids and len(g["model"]) == 3
    monkeypatch.setattr(main, "race_start", lambda r: main.dt.datetime(2020, 1, 1, tzinfo=main.UTC))
    late = api.post("/api/game/picks", json={"picks": ids[::-1]}, headers=head)
    assert late.status_code == 400 and "closed" in late.json()["detail"]


def test_join_limit(api):
    codes = [api.post("/api/game/join", json={"name": f"Player {i}"}).status_code for i in range(7)]
    assert codes == [200] * 5 + [400] * 2


def test_board(api):
    me = game.join("Racer", "x")
    game.save(me["id"], 2026, 1, ["a", "b", "c"])
    game.save("model", 2026, 1, ["b", "a", "c"])
    b = game.board(2026, {1: ["a", "b", "c"]})
    assert [(r["name"], r["points"]) for r in b] == [("Racer", 40), (game.MODEL, 20)]


def test_win_chances_behave():
    car = lambda pos, gap: {"pos": pos, "gap": gap, "stops": 1, "strength": 0.0}
    close = chances([car(1, 0), car(2, 1.0), car(3, 20)], 30, 60)[0]
    late = chances([car(1, 0), car(2, 1.0), car(3, 20)], 2, 60)[0]
    big = chances([car(1, 0), car(2, 25), car(3, 40)], 5, 60)[0]
    done = chances([car(1, 0), car(2, 1.0)], 0, 60)[0]
    assert abs(sum(close) - 1) < 1e-9 and close[0] > close[1] > close[2]
    assert late[1] < close[1] and big[0] > 0.97 and done == [1.0, 0.0]


def test_rain_mixes_wet_and_dry():
    s = main.store.seasons()["2027"]
    run = lambda r: {d["driver"]: d for d in p.predictor.predict(s["races"][0], s["lineup"], rain=r)}
    dry, wet, half = run(0), run(1), run(0.5)
    for d in dry:
        assert half[d]["win"] == pytest.approx((dry[d]["win"] + wet[d]["win"]) / 2)
    assert any(abs(dry[d]["win"] - wet[d]["win"]) > 0.005 for d in dry)


def test_recent_form_leads():
    w = p.predictor.ready()["base"]
    names = [c[0] for c in p.BASE] if isinstance(p.BASE[0], tuple) else [p.FEATURES[i][0] for i in p.BASE]
    assert names[int(np.argmax(w["w"]))] == "driver_form"


@pytest.mark.parametrize("year", [1994, 2008, 2014, 2021, 2024, 2026])
def test_whatif_recount_matches_the_real_table(api, year):
    d = api.get(f"/api/whatif/{year}").json()
    pts = next(s["points"] for s in d["scoring"] if s["id"] == d["own"])
    got = {}
    for r in d["races"]:
        for i, x in enumerate(r["order"]):
            got[x] = got.get(x, 0) + (pts[i] if i < len(pts) else 0) * r["mult"]
        for x, v in r["extra"].items():
            got[x] = got.get(x, 0) + v
    for s in api.get(f"/api/standings/{year}").json()["drivers"]:
        if s["pos"].isdigit():
            assert got.get(s["id"], 0) == pytest.approx(s["points"]), (year, s["name"])


def test_calendar_feed(api):
    r = api.get("/api/feed/2027.ics?sessions=race&alarm=30")
    lines = r.content.decode().split("\r\n")
    assert r.headers["content-type"].startswith("text/calendar")
    assert lines[0] == "BEGIN:VCALENDAR" and lines[-2] == "END:VCALENDAR"
    assert all(len(x.encode()) <= 75 for x in lines)
    n = len(main.store.seasons()["2027"]["races"])
    assert lines.count("BEGIN:VEVENT") == lines.count("TRIGGER:-PT30M") == n
    assert "\\\\," not in r.text
