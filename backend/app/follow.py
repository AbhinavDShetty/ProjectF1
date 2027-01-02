"""Where on a circuit a car was at each moment of a lap, from its measured positions. The site does the same in lib/fit.ts."""
import numpy as np
from scipy.ndimage import gaussian_filter1d


def _lay(z, to):
    """Turn, scale and shift (never mirror) that lays the points z on the points `to`, both as complex numbers."""
    a, b = z - z.mean(), to - to.mean()
    return to.mean() + a * (np.vdot(a, b) / np.vdot(a, a).real)


def follow(line, step, start, t, v, xy):
    """`line`: points (x east, z south) `step` metres apart round the lap. `start`: where the lap begins, within 300 m. `t`, `v`: seconds and
    m/s. `xy`: position (x east, z south) at each `t`. Returns metres from the start at each `t`, the start itself, the usual miss, and the clock difference in seconds.

    Wheel speed gives smooth motion and the positions say where it really was. Nothing is moved to make a corner fit."""
    line = line[:, 0] + 1j * line[:, 1]
    n, L = len(line), len(line) * step
    z = xy[:, 0] + 1j * xy[:, 1]
    s0 = np.r_[0, np.cumsum((v[1:] + v[:-1]) / 2 * np.diff(t))]
    s0 *= L / s0[-1]

    def spot(s):
        i, f = np.floor(s / step).astype(int), s / step % 1
        return line[i % n] * (1 - f) + line[(i + 1) % n] * f

    # The start is often only roughly known: some circuits time from a line far from the grid.
    tries = start + np.arange(-320, 321, 20)
    start = float(tries[np.argmin([np.abs(_lay(z, spot(q + s0)) - spot(q + s0)).mean() for q in tries])])
    prog = s0.copy()
    w = _lay(z, spot(start + prog))
    for k in range(12):
        reach = int(np.ceil((90 if k < 5 else 45) / step))
        i = np.round((start + prog) / step).astype(int)[:, None] + np.arange(-reach, reach)
        a, e = line[i % n], line[(i + 1) % n] - line[i % n]
        f = np.clip(((w[:, None] - a) * e.conj()).real / np.abs(e) ** 2, 0, 1)
        j = np.abs(w[:, None] - a - e * f).argmin(1)
        r = np.arange(len(t))
        prog = (i[r, j] + f[r, j]) * step - start
        w = _lay(z, spot(start + prog))
    miss = float(np.median(np.abs(w - spot(start + prog))))
    # Positions and speeds run on clocks that differ by up to a few tenths, which shows as a gap that follows the speed up and down.
    # Only the quick changes count: wheel speed drifts too, but slowly.
    gap, q = prog - s0, np.median(np.diff(t))
    quick = lambda x: x - gaussian_filter1d(x, 4 / q, mode="nearest")  # noqa: E731
    dv = quick(v)
    late = np.clip((quick(gap) * dv).sum() / max((dv ** 2).sum(), 1e-9), -0.6, 0.6)
    gap = gaussian_filter1d(gap - late * v, 1.2 / q, mode="nearest")
    s = s0 + gap - gap[0] - (gap[-1] - gap[0]) * t / t[-1]
    return np.clip(np.maximum.accumulate(s), 0, L), float((start + gap[0]) % L), miss, float(late)
