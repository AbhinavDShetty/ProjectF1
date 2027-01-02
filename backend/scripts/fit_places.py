"""Lay the real map (public/scenes) over the measured circuits (public/survey), so real hills, buildings and water surround them.

    python backend/scripts/fit_places.py

Writes frontend/public/survey/places.json: for each circuit the turn, scale and shift that carry map metres to survey metres.
"""
import gzip
import json
import struct
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

PUBLIC = Path(__file__).parents[2] / "frontend/public"


def even(q, n=1024):
    q = np.vstack([q, q[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(q[:, [0, 2]], axis=0).T))]
    u = np.linspace(0, d[-1], n, endpoint=False)
    return np.stack([np.interp(u, d, q[:, k]) for k in range(3)], 1)


def fit(cid):
    raw = gzip.decompress((PUBLIC / f"survey/{cid}.bin").read_bytes())
    head = json.loads(raw[4:4 + struct.unpack("<I", raw[:4])[0]])
    a = even(np.array(json.loads((PUBLIC / f"scenes/{cid}.json").read_text())["track"], float))
    b = even(np.stack([head[k] for k in "xyz"], 1))
    best = None
    for way in (1, -1):  # the map may run the other way round
        p, q = a[::way, 0] + 1j * a[::way, 2], b[:, 0] + 1j * b[:, 2]
        r = np.fft.ifft(np.fft.fft(q - q.mean()) * np.conj(np.fft.fft(p - p.mean())))
        k = np.argmax(np.abs(r))
        g, t = r[k] / (np.abs(p - p.mean()) ** 2).sum(), q.mean()
        t = q.mean() - g * p.mean()
        tree = cKDTree(np.c_[q.real, q.imag])
        for _ in range(60):
            w = g * p + t
            d, i = tree.query(np.c_[w.real, w.imag])
            ok = d <= max(6, np.percentile(d, 85))
            x, y = p[ok], q[i[ok]]
            g = np.vdot(x - x.mean(), y - y.mean()) / (np.abs(x - x.mean()) ** 2).sum()
            g *= min(1.07, max(0.94, abs(g))) / abs(g)  # both are in metres, so never let it shrink onto one spot
            t = y.mean() - g * x.mean()
        w = g * p + t
        d, i = tree.query(np.c_[w.real, w.imag])
        up = float(np.median(b[i, 1] - a[::way, 1]))
        if best is None or d.mean() < best[0]:
            best = (float(d.mean()), float(np.percentile(d, 95)), g, t, up, float(np.percentile(np.abs(b[i, 1] - a[::way, 1] - up), 90)))
    return best


if __name__ == "__main__":
    out = {}
    for f in sorted((PUBLIC / "survey").glob("*.bin")):
        err, worst, g, t, up, rough = fit(f.stem)
        out[f.stem] = [round(v, 5) for v in (g.real, g.imag)] + [round(v, 2) for v in (t.real, t.imag, up)]
        print(f"{f.stem:18} off {err:5.1f} m, worst {worst:5.1f} m, scale {abs(g):.4f}, turn {np.degrees(np.angle(g)):7.2f}, height off {rough:4.1f} m")
    (PUBLIC / "survey/places.json").write_text(json.dumps(out, separators=(",", ":")))
