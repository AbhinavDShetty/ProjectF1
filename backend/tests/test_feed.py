"""The repair of raw car data, on made-up laps where the truth is known."""
import numpy as np

from app.feed import along, clean, moved, sparse
from app.telemetry import struck

T = np.arange(0, 30, 0.2)


def lap(speed):
    """Rows every 0.25 s for a car on a straight, and its positions."""
    t = np.arange(0, 30.1, 0.25)
    v = speed(t)
    x = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 7.2 * 0.25)]
    return [[a, b, 5, 80, 0, 9000 + i % 7] for i, (a, b) in enumerate(zip(t, v))], [[a, b, 0] for a, b in zip(t, x)]


def test_104_is_not_a_reading():
    car, loc = lap(lambda t: 200 + t)
    for r in car[40:44]:
        r[3] = r[4] = 104
    out = clean(T, car, loc)
    assert out["brk"].sum() == 0 and abs(out["thr"] - 80).max() < 1e-6


def test_frozen_feed_follows_the_positions():
    wave = lambda t: 200 + 60 * np.sin(t / 2)
    car, loc = lap(wave)
    for r in car[41:61]:  # five seconds of the same row
        r[1:] = car[40][1:]
    out = clean(T, car, loc)
    assert abs(out["v"] - wave(T)).max() < 15 and 20 < out["est"].sum() < 30
    assert clean(T, lap(wave)[0], loc)["est"].sum() == 0


def test_doubled_and_shuffled_rows():
    car, loc = lap(lambda t: 150 + 2 * t)
    a, b = clean(T, car, loc), clean(T, car[::-1] + car[:20], loc[::-1])
    assert all(np.allclose(a[k], b[k]) for k in a)


def test_deleted_laps():
    m = ["CAR 55 (SAI) TIME 1:23.576 DELETED - TRACK LIMITS AT TURN 4 LAP 3 16:02:17", "CAR 3 (RIC) LAP DELETED - TRACK LIMITS AT TURN 9 LAP 6 15:10:24 (PIT)", "GREEN LIGHT", None]
    assert struck(m) == {(55, 83.576, 3), (3, None, 6)}


def test_few_positions_follow_the_known_road():
    a = np.linspace(0, 2 * np.pi, 400)
    road = np.stack([500 * np.cos(a), 300 * np.sin(a), a], 1)
    far = np.r_[0, np.cumsum(np.hypot(*np.diff(road[:, :2], axis=0).T))]
    t = np.arange(0, 40.01, 0.2)
    v = 220 + 80 * np.sin(t / 3)
    s = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 7.2 * 0.2)]
    s *= far[-1] / s[-1]
    x, y = np.interp(s, far, road[:, 0]), np.interp(s, far, road[:, 1])
    loc = moved([[q, x[i], y[i], 0] for q, i in zip(t, np.arange(len(t)) // 15 * 15)])
    assert sparse(loc) and len(loc) < 20
    X, Y, _ = along(t, np.full(len(t), 200.0), loc, road)  # even with the speed wrong, the fixes pull it into place
    assert np.hypot(X - x, Y - y)[10:-10].max() < 30
