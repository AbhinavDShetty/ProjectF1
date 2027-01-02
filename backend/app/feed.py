"""Repairs one lap of raw car data.

The feed has three habits that put things on a chart that never happened:
  * 104 in the throttle or brake channel means "no reading". It is not full throttle, and not braking.
  * It repeats the last row while nothing new arrives, for a second or more, then jumps.
  * Rows can be missing, doubled or out of order.
Positions freeze as well, and in a few sessions a new one comes only every three seconds.

A new row comes about four times a second, and a car at 320 km/h covers 25 m between two of them. The first row that says
"braking" is therefore up to 25 m late, so the moment itself is worked out from how the speed falls around it.
"""
import numpy as np

LONG = 1.5  # seconds without news after which the car's positions tell its speed better than a straight line does
DOUBT = 0.7


def _pace(t, tl, xy):
    """Speed in km/h from position fixes, over two seconds: fixes are uneven, and a shorter stretch is mostly noise."""
    path = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
    return (np.interp(t + 1, tl, path) - np.interp(t - 1, tl, path)) / 2 * 3.6


def moved(loc):
    """Position rows in order of time, without the repeats of a place the car has long left."""
    loc = np.array(loc, float)
    loc = loc[np.unique(loc[:, 0], return_index=True)[1]]
    return loc[np.r_[True, np.hypot(*np.diff(loc[:, 1:3], axis=0).T) > 0.3]]


def sparse(loc):
    """Too few positions to draw the road from."""
    return len(loc) < 20 or float(np.median(np.diff(loc[:, 0]))) > 0.9


def along(t, v, loc, road):
    """Places a car on a known `road` (rows of x, y, z for one lap from the line) from its speed and a few positions."""
    road = np.array(road, float)
    far = np.r_[0, np.cumsum(np.hypot(*np.diff(road[:, :2], axis=0).T))]
    run = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 7.2 * np.diff(t))]
    run *= far[-1] / run[-1]
    fine = np.arange(0, far[-1], 2.0)
    rx, ry = np.interp(fine, far, road[:, 0]), np.interp(fine, far, road[:, 1])
    at, off = [0.0], [0.0]
    for q, x, y in loc[(loc[:, 0] > 1) & (loc[:, 0] < t[-1] - 1)][:, :3]:
        guess = np.interp(q, t, run) + off[-1]
        k = np.abs(fine - guess) < 250
        gap = np.hypot(rx[k] - x, ry[k] - y)
        if k.any() and gap.min() < 25:
            at.append(q)
            off.append(fine[k][gap.argmin()] - np.interp(q, t, run))
    s = np.clip(np.maximum.accumulate(run + np.interp(t, at + [t[-1]], off + [0.0])), 0, far[-1])
    return [np.interp(s, far, road[:, c]) for c in range(3)]


def pressed(f):
    """Braking in the rows of `f` as [from, to] in seconds, each start placed where the falling speed meets the speed before it.
    Also the row just before each start with the speed the car had reached when it began."""
    f = f[np.isfinite(f[:, 4]) & (f[:, 4] >= 0) & (f[:, 4] <= 100)]
    on, edge, knee = f[:, 4] > 0, [], []
    for i in range(1, len(f)):
        (t0, v0), (t1, v1) = f[i - 1, :2], f[i, :2]
        if on[i] and not on[i - 1]:
            at = (t0 + t1) / 2
            if i + 1 < len(f) and t1 - t0 <= LONG and f[i + 1, 0] - t1 <= DOUBT:
                fall = (v1 - f[i + 1, 1]) / (f[i + 1, 0] - t1)
                rise = np.clip((v0 - f[i - 2, 1]) / max(t0 - f[i - 2, 0], 0.1), -40, 40) if i > 1 else 0
                if fall > 50 and fall + rise > 30:  # km/h a second; a mere touch of the brake shows no clear knee
                    at = float(np.clip((v1 - v0 + fall * t1 + rise * t0) / (fall + rise), t0, t1))
                    knee.append((t0, at, v0 + rise * (at - t0)))
            edge.append([at, f[-1, 0]])
        elif on[i - 1] and not on[i]:
            if edge:
                edge[-1][1] = (t0 + t1) / 2
            else:
                edge.append([f[0, 0], (t0 + t1) / 2])
    if len(f) and on.all():
        edge = [[f[0, 0], f[-1, 0]]]
    return edge, knee


def clean(t, car, loc):
    """`car`: rows of time, speed, gear, throttle, brake, revs. `loc`: rows of time, x, y in metres. Values at times `t`,
    with `est` marking moments that were worked out because the feed had nothing."""
    num = lambda q: np.array([[np.nan if v is None else v for v in r] for r in q], float)
    car, loc = num(car), moved(loc)
    car = car[np.isfinite(car[:, 0]) & np.isfinite(car[:, 1])]
    car = car[np.unique(car[:, 0], return_index=True)[1]]
    # Only rows that bring news. Speed and revs never both stand still on a moving car.
    new = np.r_[True, (np.diff(car[:, 1]) != 0) | (np.diff(np.nan_to_num(car[:, 5])) != 0)]
    new[-1] = True
    f = car[new]
    # A speed can also stay old while the revs move on. It shows as the same speed twice, then a jump no car can make.
    s, i = f[:, :2].tolist(), 1
    while i < len(s) - 1:
        g = (s[i + 1][1] - s[i][1]) / 3.6 / max(s[i + 1][0] - s[i][0], 0.15) / 9.81
        if s[i][1] == s[i - 1][1] and not -6.5 < g < 2.5:
            del s[i]
            i = max(1, i - 1)
        else:
            i += 1
    tf, vf = np.array(s).T
    spans, knees = pressed(f)
    # A straight line between two rows would start to slow the car as soon as the first of them.
    extra = [(at, w) for a, at, w in knees if a < at and not np.any(np.abs(tf - at) < 0.02)]
    if extra:
        k = np.array(extra)
        tf, vf = np.r_[tf, k[:, 0]], np.r_[vf, k[:, 1]]
        tf, vf = tf[np.argsort(tf, kind="stable")], vf[np.argsort(tf, kind="stable")]
    v = np.interp(t, tf, vf)
    nxt = np.clip(np.searchsorted(tf, t, "right"), 1, len(tf) - 1)
    hole = (tf[nxt] - tf[nxt - 1]) * ((t >= tf[0]) & (t <= tf[-1]))

    # Across a long hole use the speed the positions give, once they are shown to agree with the speeds on either side.
    for a, b in {(tf[k - 1], tf[k]) for k in nxt[hole > LONG]}:
        inside, fixes = (t > a) & (t < b), loc[(loc[:, 0] > a) & (loc[:, 0] < b)]
        if len(fixes) < (b - a) * 2:
            continue  # the positions stood still as well
        good = (hole <= DOUBT) & (np.abs(t - (a + b) / 2) < 25)
        if good.sum() < 20:
            continue
        lags = np.arange(-0.6, 1.01, 0.1)
        lag = min(lags, key=lambda q: np.abs(_pace(t[good] + q, loc[:, 0], loc[:, 1:3]) - v[good]).mean())
        p = lambda q: np.mean([_pace(np.atleast_1d(q) + lag + o, loc[:, 0], loc[:, 1:3]) for o in (-0.4, 0, 0.4)], 0)
        va, vb = np.interp([a, b], tf, vf)
        ea, eb = va - p(a)[0], vb - p(b)[0]
        v[inside] = np.maximum(0, p(t[inside]) + ea + (eb - ea) * (t[inside] - a) / (b - a))

    def known(c, top):
        k = np.isfinite(f[:, c]) & (f[:, c] >= 0) & (f[:, c] <= top)
        return f[k, 0], f[k, c]
    def far(tk):
        """Seconds between the readings around each moment."""
        if len(tk) < 2:
            return np.full(len(t), 99.0)
        i = np.clip(np.searchsorted(tk, t, "right"), 1, len(tk) - 1)
        return np.maximum(tk[i] - tk[i - 1], t - tk[-1])
    def hold(tk, q):
        return q[np.clip(np.searchsorted(tk, t, "right") - 1, 0, len(q) - 1)] if len(q) else np.zeros(len(t))
    tt, thr = known(3, 100)
    for a, at, _ in knees:  # the foot stays down until the car brakes
        k = np.searchsorted(tt, at)
        if 0 < k < len(tt) and tt[k - 1] <= a < at - 0.06 and thr[k] < thr[k - 1]:
            tt, thr = np.insert(tt, k, at - 0.05), np.insert(thr, k, thr[k - 1])
    thr = np.interp(t, tt, thr) if len(tt) else np.zeros(len(t))
    tb, _ = known(4, 100)
    push = np.gradient(v / 3.6, np.maximum.accumulate(t + np.arange(len(t)) * 1e-9)) / 9.81
    unsure = far(tb) > DOUBT
    half = np.median(np.diff(t)) / 2  # each moment stands for the time around it
    brk = np.where(unsure, (push < -1.3) & (thr < 30), np.any([(t + half >= a) & (t + half < b) for a, b in spans], 0) if spans else False)
    # No throttle reading for a while: a car that gains speed is on it, one that brakes is off it.
    blind = far(tt) > LONG
    span = max(1, round(1 / max(np.median(np.diff(t)), 0.01)))  # over a second, as speed from positions is uneven; drag alone slows a car by about half a g
    calm = np.convolve(np.pad(push, span, mode="edge"), np.ones(span) / span, "same")[span:-span]
    thr = np.where(blind, np.where(calm > -0.6, 100, 0), thr)
    tr, rpm = known(5, 20000)
    tg, gear = known(2, 8)
    gear, rpm = hold(tg, gear), np.interp(t, tr, rpm) if len(tr) else np.zeros(len(t))
    # Gear and revs of a silent stretch: what the same driver used at that speed elsewhere on the lap, speeding up or slowing down.
    lost = far(tg) > LONG
    lost |= hole > LONG
    for up in (True, False):
        mine, like = np.nonzero(lost & ((push > -0.25) == up))[0], np.nonzero(~lost & ((push > -0.25) == up))[0]
        if len(like) > 20:
            for i in mine:
                k = like[np.argsort(np.abs(v[like] - v[i]))[:5]]
                gear[i], rpm[i] = np.median(gear[k]), np.median(rpm[k])
    # The same as times, exact where the car reported its brake and to the nearest moment elsewhere.
    flip = np.flatnonzero(np.diff(np.r_[0, brk.astype(int), 0]))
    def near(q, side):
        """The reported start (0) or end (1) of braking that this moment stands for."""
        k = min((x[side] for x in spans), key=lambda x: abs(x - q), default=q)
        return float(k if abs(k - q) <= 2 * half else q)
    on = [[max(0.0, near(t[a] - half, 0) if a else 0.0), near(t[b] - half, 1) if b < len(t) else float(t[-1])] for a, b in zip(flip[::2], flip[1::2])]
    on = [[a, b] for a, b in on if b > a]
    return {"on": on, "v": v, "thr": thr, "brk": brk.astype(int), "gear": gear.astype(int), "rpm": rpm,
            "est": ((hole > LONG) | blind).astype(int)}
