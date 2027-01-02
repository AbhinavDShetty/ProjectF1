"""Uses the 2026 Abu Dhabi race (downloaded once, then cached)."""
import asyncio
import datetime as dt

import httpx
import pytest

from app import live as lv

KEY = 11436


@pytest.fixture(scope="module")
def race():
    lv.api.c, lv.api.gate, lv._replay_lock = httpx.AsyncClient(timeout=40), asyncio.Lock(), asyncio.Lock()
    return asyncio.run(lv.replay(KEY))


def test_final_order_is_the_official_result(race):
    a, b = lv.replay_span(race)
    s = lv.snapshot(race, b, final=True)
    assert [r["code"] for r in s["rows"][:5]] == ["VER", "PIA", "ANT", "RUS", "NOR"]
    assert s["official"]
    assert s["state"] == "CHEQUERED"
    assert s["lap"] == 58


def test_norris_was_ahead_on_the_road_before_his_penalty(race):
    s = lv.snapshot(race, lv.replay_span(race)[1] - 12, final=True)
    assert not s["official"]
    assert [r["code"] for r in s["rows"][:5]] == ["VER", "PIA", "ANT", "NOR", "RUS"]


def test_mid_race(race):
    a, b = lv.replay_span(race)
    s = lv.snapshot(race, (a + b) / 2, final=True)
    running = [r for r in s["rows"] if not r["out"]]
    assert 15 <= len(running) <= 22
    assert all(0 <= r["progress"] < 1 for r in running if r["progress"] is not None)
    assert [r["pos"] for r in running] == sorted(r["pos"] for r in running)
    assert all(m["t"] <= s["t"] for m in s["messages"])
    assert race.trace


def test_live_mode_does_not_retire_running_cars(race):
    """Live sees only rows up to now, so rebuild the session as the poller would have it."""
    a, b = lv.replay_span(race)
    t = (a + b) / 2
    s = lv.Session(race.meta)
    s.drivers, s.pos, s.gaps, s.stints, s.pits, s.rc = race.drivers, race.pos, race.gaps, race.stints, race.pits, race.rc
    for n, laps in race.laps.items():
        for k, (t0, d, o) in laps.items():
            if t0 <= t:
                s.laps[n][k] = (t0, d if d and t0 + d <= t else None, o)
    live = {r["code"] for r in lv.snapshot(s, t)["rows"] if r["out"]}
    truth = {r["code"] for r in lv.snapshot(race, t, final=True)["rows"] if r["out"]}
    assert live - truth == set()


def test_window():
    s = [{"date_start": "2027-03-14T15:00:00+00:00", "date_end": "2027-03-14T17:00:00+00:00"}]
    at = lambda h, m: dt.datetime(2027, 3, 14, h, m, tzinfo=dt.timezone.utc)
    assert lv.Live.pick(s, at(14, 44)) is None
    assert lv.Live.pick(s, at(14, 46))
    assert lv.Live.pick(s, at(17, 29))
    assert lv.Live.pick(s, at(17, 31)) is None


def test_espn_fallback():
    meta = {"session_key": 1, "session_name": "Race", "circuit_short_name": "Yas", "country_name": "UAE", "year": 2026,
            "date_start": "2026-12-06T13:00:00+00:00"}
    j = httpx.get(lv.ESPN, params={"dates": "20261206"}, timeout=20).json()
    s = lv.espn_snapshot(j, meta)
    assert s["rows"][0]["name"] == "Max Verstappen"
    assert s["state"] == "CHEQUERED"


def test_poller_end_to_end(monkeypatch):
    """Drive the real poller at a finished session, then cut OpenF1 off as it does for guests mid-race."""
    async def go():
        lv.api.c, lv.api.gate = httpx.AsyncClient(timeout=40), asyncio.Lock()
        live = lv.Live()
        meta = (await lv.api.get("sessions", f"session_key={KEY}"))[0]
        s = lv.Session(meta)
        await live.poll_openf1(s, 0)
        before = len(s.rc)
        await live.poll_openf1(s, 1)  # incremental: must not add the same rows again
        assert len(s.rc) == before > 100
        assert s.trace and len(s.drivers) == 22
        assert lv.snapshot(s, lv.ts(meta["date_end"]))["rows"][0]["code"] == "VER"

        async def refuse(*a):
            raise httpx.HTTPStatusError("401", request=None, response=None)

        async def sched():
            return []
        monkeypatch.setattr(lv, "ESPN", lv.ESPN + "?dates=" + meta["date_end"][:10].replace("-", ""))  # the board moves on to the next season
        monkeypatch.setattr(live, "poll_openf1", refuse)
        monkeypatch.setattr(live, "schedule", sched)
        monkeypatch.setattr(live, "pick", lambda *a: meta)
        job = asyncio.create_task(live.run())
        for _ in range(60):
            await asyncio.sleep(0.25)
            if live.source:
                break
        job.cancel()
        assert live.source == "espn" and live.error is None
        assert live.data["rows"][0]["name"] == "Max Verstappen"
    asyncio.run(go())
