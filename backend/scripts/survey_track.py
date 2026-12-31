"""Measure a real circuit from a full-size reference model kept outside this repo.

Only numbers come out: road position, width, height and slope, where grass, gravel and tarmac lie,
and where barriers, stands, bridges and trees stand. No models, textures or logos are copied.

    python backend/scripts/survey_track.py monza E:/path/to/track/folder

Writes frontend/public/survey/<id>.json and <id>.png (the ground beside the road, unrolled).
"""
import json
import re
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_closing, gaussian_filter, gaussian_filter1d, label, median_filter

sys.path.insert(0, str(Path(__file__).parent))
from build_laps import centre, racing_line  # noqa: E402
from kn5_read import load  # noqa: E402

PUBLIC = Path(__file__).parents[2] / "frontend/public"
# Which files and folders describe the layout we want.
LAYOUT = {"monza": dict(ground="2_2025.kn5", look=["rj_monza.kn5", "2025.kn5"], line="raceday/ai/fast_lane.ai")}
Q = 4  # drawing resolution, points per metre
REACH, BIN = 80, 0.25  # metres measured each side of the road, and step


def resample(P, m):
    q = np.vstack([P, P[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(q[:, [0, 2]], axis=0).T))]
    s = np.linspace(0, d[-1], m, endpoint=False)
    return np.stack([np.interp(s, d, q[:, k]) for k in range(q.shape[1])], 1)


def fit(site, ref):
    """Turn, scale and shift the reference onto the site's map. Both are x east, z south."""
    X, Y = resample(ref, 1500)[:, [0, 2]], resample(np.c_[site[:, 0], site[:, 0] * 0, site[:, 1]], 6000)[:, [0, 2]]
    best = (9e9,)
    for deg in range(0, 360, 20):
        a = np.radians(deg)
        R, s = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]]), 1.0
        t = Y.mean(0) - R @ X.mean(0)
        for _ in range(30):
            p = X[::8]
            D = (((s * p @ R.T + t)[:, None] - Y[None, ::6]) ** 2).sum(2)
            q = Y[D.argmin(1) * 6]
            pc, qc = p - p.mean(0), q - q.mean(0)
            U, W, V = np.linalg.svd(qc.T @ pc)
            K = np.diag([1, np.sign(np.linalg.det(U @ V))])
            R = U @ K @ V
            s = float((W * np.diag(K)).sum() / (pc ** 2).sum())
            t = q.mean(0) - s * R @ p.mean(0)
        e = float(np.sqrt(D.min(1)).mean())
        if e < best[0]:
            best = (e, s, R, t)
    return best


class Sheet:
    """A drawing seen from above, in the reference's own coordinates."""

    def __init__(self, lo, hi):
        self.lo = lo
        self.im = Image.new("L", tuple(((hi - lo) * Q).astype(int)), 0)
        self.d = ImageDraw.Draw(self.im)

    def add(self, m, v=1, outline=False):
        p = (m["v"][:, [0, 2]] - self.lo) * Q
        for t in m["i"]:
            self.d.polygon([tuple(p[k]) for k in t], fill=v, outline=v if outline else None)

    def at(self, X, Z):
        a = np.asarray(self.im)
        return a[np.clip(((Z - self.lo[1]) * Q).astype(int), 0, a.shape[0] - 1), np.clip(((X - self.lo[0]) * Q).astype(int), 0, a.shape[1] - 1)]


def ground_kind(name):
    u = re.sub(r"^\d+", "", name).upper()
    for keys, c in ((("WALL",), 9), (("GRASS", "GRS"), 1), (("SAND",), 2), (("KERB", "CURB"), 5), (("PITS",), 6), (("CONC", "CNC"), 4), (("TARM", "OUT", "GRILL"), 4), (("ROAD", "ASPH"), 3)):
        if any(k in u for k in keys):
            return c
    return 0


def smooth(a, med=5, sig=1.0):
    a = median_filter(np.asarray(a, float), med, mode="wrap")
    return gaussian_filter1d(a, sig, mode="wrap") if sig else a


def rects(mask, lo, least):
    """Turned rectangles round each separate shape: centre, half length, half depth, direction."""
    lab, k = label(binary_closing(mask, iterations=3))
    out = []
    for i in range(1, k + 1):
        z, x = np.nonzero(lab == i)
        if len(x) < least * 4:
            continue
        p = np.stack([x, z], 1) / 2 + lo
        c = p.mean(0)
        w, V = np.linalg.eigh(np.cov((p - c).T))
        ax = V[:, 1]
        a, b = (p - c) @ ax, (p - c) @ np.array([-ax[1], ax[0]])
        qa, qb = np.percentile(a, [0.5, 99.5]), np.percentile(b, [1.5, 98.5])
        out.append((c + ax * qa.mean() + np.array([-ax[1], ax[0]]) * qb.mean(), np.ptp(qa) / 2, np.ptp(qb) / 2, ax))
    return out


def main(cid, folder):
    D, cfg = Path(folder), LAYOUT[cid]
    b = (D / cfg["line"]).read_bytes()
    k = struct.unpack_from("<4i", b)[1]
    A = np.frombuffer(b, "<f4", k * 5, 16).reshape(k, 5)[:, :3].astype(float)
    E = np.frombuffer(b[20 + k * 20:20 + k * 92], "<f4").reshape(k, 18)[:, 5:7]  # rough room left and right
    P, length = centre(cid)
    n = len(P)
    err, s, R, t = fit(P, A)
    to = lambda q: s * np.asarray(q) @ R.T + t  # noqa: E731
    print(f"lined up: {err:.2f} m apart on average, scale {s:.4f}")

    _, _, _, ground, _ = load(D / cfg["ground"])
    look = {}
    for f in cfg["look"]:
        _, _, M, out, _ = load(D / f)
        for m in out:
            if m["rend"]:
                look.setdefault(M[m["mat"]]["name"], []).append(m)
    pts = np.vstack([m["v"] for m in ground])[:, [0, 2]]
    lo, hi = pts.min(0) - 60, pts.max(0) + 60
    surf, walls, white = Sheet(lo, hi), Sheet(lo, hi), Sheet(lo, hi)
    for c in (1, 2, 4, 6, 3, 5):
        for m in ground:
            if ground_kind(m["name"]) == c:
                surf.add(m, c)
    for m in ground:
        if ground_kind(m["name"]) == 9:
            walls.add(m, 1, True)
    for m in look.get("whiteline", []):
        white.add(m, 1, True)
    sheet = lambda names: [s_ for s_ in [Sheet(lo, hi)] if not [s_.add(m, 1, True) for q in names for m in look.get(q, [])] or True][0]  # noqa: E731
    tyre, conc, wire, tree = sheet(["tyres"]), sheet(["walls", "walls_new", "wall2"]), sheet(["fences2", "fences1"]), sheet(["trees", "tree8"])

    # Road centre and width between the white lines.
    def normals(C):
        d = np.roll(C, -2, 0) - np.roll(C, 2, 0)
        d /= np.hypot(*d.T)[:, None]
        return np.stack([-d[:, 1], d[:, 0]], 1)
    N, L = normals(A[:, [0, 2]]), np.arange(0, 20, 0.125)
    side = []
    for j, g in enumerate((-1, 1)):
        w = white.at(A[:, :1] + g * N[:, :1] * L, A[:, 2:] + g * N[:, 1:] * L) > 0
        w &= L[None] >= E[:, j:j + 1] - 0.4
        d = np.where(w.any(1), L[w.argmax(1)] + 0.15, E[:, j] + 0.6)
        side.append(smooth(np.minimum(d, E[:, j] + 3), 9, 1.5))
    C = A.copy()
    C[:, [0, 2]] += N * ((side[1] - side[0]) / 2)[:, None]
    half = (side[0] + side[1]) / 2
    # One measured point for each point of the site's lap, so its timing still fits the corners.
    fine = resample(np.c_[C, half], 24000)
    F = to(fine[:, [0, 2]])
    j0 = int(np.argmin(((F - P[0]) ** 2).sum(1)))
    idx, at = [], j0
    for q in P:
        w = np.arange(at - 5, at + 60) % len(F)
        at = at - 5 + int(((F[w] - q) ** 2).sum(1).argmin())
        idx.append(at)
    drift = np.array(idx) - j0 - np.arange(n) * len(F) / n
    idx = j0 + np.arange(n) * len(F) / n + gaussian_filter1d(drift, 6, mode="wrap")
    pick = lambda a: np.interp(idx % len(F), np.arange(len(F) + 1), np.r_[a, a[:1]])  # noqa: E731
    c = np.stack([pick(fine[:, 0]), pick(fine[:, 1]), pick(fine[:, 2])], 1)
    for q in (0, 2):
        c[:, q] = gaussian_filter1d(c[:, q], 0.7, mode="wrap")
    half = np.clip(gaussian_filter1d(pick(fine[:, 3]), 1.5, mode="wrap"), 4.2, 8)
    N = normals(c[:, [0, 2]])

    # Height and slope of the road from its own surface points.
    from scipy.spatial import cKDTree
    rp = np.vstack([m["v"] for m in ground if ground_kind(m["name"]) in (1, 2, 3, 4, 5)])
    tr = cKDTree(rp[:, [0, 2]])

    def height(xz, r=3.0):
        d, i = tr.query(xz, k=4, distance_upper_bound=r)
        w = np.where(np.isfinite(d), 1 / (d + 0.05), 0)
        y = np.where(np.isfinite(d), rp[np.minimum(i, len(rp) - 1), 1], 0)
        return np.where(w.sum(-1) > 0, (w * y).sum(-1) / np.maximum(w.sum(-1), 1e-9), np.nan)
    xz = c[:, [0, 2]]
    y0 = np.where(np.isnan(height(xz)), c[:, 1], height(xz))
    yl, yr = (np.where(np.isnan(h := height(xz + g * N * (half[:, None] - 1))), y0, h) for g in (-1, 1))
    y, slope = smooth(y0, 5, 2), smooth(np.clip((yr - yl) / (2 * half - 2), -0.12, 0.12), 9, 3)
    track = np.array(json.loads((PUBLIC / f"scenes/{cid}.json").read_text())["track"])
    lift = float(np.median(track[:, 1]) - np.median(y))

    # Beside the road: kerbs, barrier distance and kind, trees, and the unrolled ground.
    U = np.arange(0, REACH, BIN)
    out = {k_: [] for k_ in ("kerb", "wall", "kind", "wire", "tree", "drop")}
    # The picture has two rows per path point; red is gravel, green is tarmac.
    W2 = int(REACH / BIN)
    strip = np.zeros((n * 2, W2 * 2, 3), np.uint8)
    between = lambda a: np.stack([a, (a + np.roll(a, -1, 0)) / 2], 1).reshape(2 * n, *a.shape[1:])  # noqa: E731
    xz2, N2, half2 = between(xz), between(N), between(half)
    for j, g in enumerate((-1, 1)):
        X, Z = (xz[:, i:i + 1] + g * N[:, i:i + 1] * (half[:, None] + U) for i in (0, 1))
        kd = surf.at(X, Z)
        kb = (kd[:, U < 5] == 5)
        first = np.where(kb.any(1), U[kb.argmax(1)], 9)
        out["kerb"].append(np.where(first < 1.6, np.clip(kb.sum(1) * BIN, 0, 3.2), 0))
        w = walls.at(X, Z) > 0
        w[:, U < 0.6] = False
        d = np.where(w.any(1), U[w.argmax(1)], np.nan)
        d = np.where(np.isnan(d), np.nanmedian(d), d)
        d = smooth(np.clip(d, 0.8, REACH - 4), 5, 0.8)
        out["wall"].append(d)
        near = (U[None] > d[:, None] - 2.2) & (U[None] < d[:, None] + 1.6)
        kind = np.where(((tyre.at(X, Z) > 0) & near).any(1), 2, np.where(((conc.at(X, Z) > 0) & near).any(1), 1, 0))
        out["kind"].append(median_filter(kind, 5, mode="wrap"))
        out["wire"].append(median_filter((((wire.at(X, Z) > 0) & (U[None] > d[:, None] - 1) & (U[None] < d[:, None] + 5)).any(1)).astype(int), 7, mode="wrap"))
        tt = (tree.at(X, Z) > 0) & (U[None] > d[:, None])
        out["tree"].append(smooth(np.where(tt.any(1), U[tt.argmax(1)], REACH), 9, 1))
        e = height(xz + g * N * (half + d - 0.5)[:, None], 6)
        out["drop"].append(smooth(np.clip(np.where(np.isnan(e), 0, e - (y + g * slope * half)), -4, 4), 7, 2))
        m = surf.at(*(xz2[:, i:i + 1] + g * N2[:, i:i + 1] * (half2[:, None] + U) for i in (0, 1)))
        for q, what in ((0, (2,)), (1, (3, 4, 5, 6))):
            strip[:, j * W2:(j + 1) * W2, q] = gaussian_filter(np.isin(m, what) * 255.0, (1.2, 1.5), mode=("wrap", "nearest"))
    sx = to(xz)
    dist = np.r_[0, np.cumsum(np.hypot(*np.diff(sx, axis=0).T))]

    def spot(p):
        i = int(((sx - p) ** 2).sum(1).argmin())
        v = p - sx[i]
        return i, float(v @ (N[i] @ R.T))

    # Stands and pit buildings as plain boxes.
    boxes = {}
    for kind, names, least in (("stand", ["gstand", "gstand-alpha"], 60), ("pit", ["box", "box_M"], 300)):
        m = np.asarray(sheet(names).im)[::2, ::2] > 0
        v = np.vstack([q["v"] for a in names for q in look.get(a, [])])
        got = []
        for ctr, hl, hd, ax in rects(m, lo, least):
            r = v[:, [0, 2]] - ctr
            a, bb = r @ ax, r @ np.array([-ax[1], ax[0]])
            q = v[(np.abs(a) < hl + 1) & (np.abs(bb) < hd + 1)]
            if len(q) < 8 or hl < 4 or (kind == "stand" and np.ptp(q[:, 1]) > 3 * hd):  # too steep to be seats
                continue
            p = to(ctr)
            i, lat = spot(p)
            if abs(lat) > 130:
                continue
            ax2 = R @ ax
            ya, yb = np.percentile(q[:, 1], [2, 99.5])
            got.append([*p.round(1).tolist(), round(hl * s, 1), round(hd * s, 1), round(float(np.arctan2(ax2[1], ax2[0])), 3), round(ya + lift, 1), round(yb + lift, 1)])
            print(f"  {kind}: {2*hl:.0f} x {2*hd:.0f} m, {yb-ya:.1f} m high, at {dist[i]:.0f} m, {lat:+.0f} m from the road")
        boxes[kind] = got

    # Whatever crosses above the road: bridges and gantries.
    over = np.zeros(n)
    low = np.full(n, 99.0)
    names = [q for q in look if not q.startswith(("tree", "horiz", "top", "flag"))]
    tr2 = cKDTree(xz)
    by = {}
    for q in names:
        for m in look[q]:
            mid = m["v"][m["i"]].mean(1)
            d, i = tr2.query(mid[:, [0, 2]], distance_upper_bound=6)
            ok = np.isfinite(d)
            ok[ok] &= (mid[ok, 1] - y[i[ok]] > 3.8) & (d[ok] < half[i[ok]] - 1)
            for a, h in zip(i[ok], mid[ok, 1]):
                over[a] += 1
                low[a] = min(low[a], h - y[a])
                by.setdefault(int(a), {}).setdefault(q, 0)
                by[int(a)][q] += 1
    cross, i = [], 0
    while i < n:
        if over[i] < 3:
            i += 1
            continue
        e = i
        while e + 1 < n and over[e + 1:e + 4].max(initial=0) >= 3:
            e += 1
        tops = {}
        for a in range(i, e + 1):
            for q, m in by.get(a, {}).items():
                tops[q] = tops.get(q, 0) + m
        cross.append([round((i + e) / 2, 1), int(e - i + 1), round(float(low[i:e + 1].min()), 1), max(tops, key=tops.get)])
        i = e + 1
    print("  over the road:", [[round(q[0] * length / n), *q[1:]] for q in cross])

    # The old banked oval, as cross-sections: inner edge, outer edge and their heights.
    bank = []
    for m in look.get("asph-pitlane", []):
        v = m["v"]
        if np.ptp(v[:, 0]) + np.ptp(v[:, 2]) < 400:
            continue
        p = v[:, [0, 2]]
        M_ = np.c_[2 * p, np.ones(len(p))]
        cx, cz, _ = np.linalg.lstsq(M_, (p ** 2).sum(1), rcond=None)[0]
        th = np.unwrap(np.sort(np.arctan2(p[:, 1] - cz, p[:, 0] - cx)))
        raw = np.arctan2(p[:, 1] - cz, p[:, 0] - cx)
        gap = np.argmax(np.diff(np.r_[th, th[0] + 2 * np.pi]))
        a0 = th[(gap + 1) % len(th)]
        ang = (raw - a0) % (2 * np.pi)
        rad = np.hypot(p[:, 0] - cx, p[:, 1] - cz)
        rows = []
        for a in np.arange(0, ang.max(), 0.05):
            w = (ang >= a - 0.03) & (ang < a + 0.08)
            if w.sum() < 4:
                continue
            i1, i2 = np.nonzero(w)[0][rad[w].argmin()], np.nonzero(w)[0][rad[w].argmax()]
            u = np.array([np.cos(a + a0 + 0.025), np.sin(a + a0 + 0.025)])
            q1, q2 = (to(np.array([cx, cz]) + u * rad[k_]) for k_ in (i1, i2))
            rows.append([*q1.round(1).tolist(), round(v[i1, 1] + lift, 1), *q2.round(1).tolist(), round(v[i2, 1] + lift, 1)])
        bank.append(rows)
        print(f"  banking: {len(rows)} sections, width {np.median([np.hypot(q[3]-q[0], q[4]-q[1]) for q in rows]):.1f} m, rise {np.median([q[5]-q[2] for q in rows]):.1f} m")

    line = racing_line(sx, half[::2][:n // 2] - 0.95)
    # The lap's speed dips should sit on the corners: how far along to move it.
    lap, shift = json.loads((PUBLIC / f"laps/{cid}.json").read_text())["lap"], 0.0
    if lap:
        q = sx + N @ R.T * line[:, None]
        e = np.roll(q, -1, 0) - q
        bend = np.abs(gaussian_filter1d(np.gradient(np.unwrap(np.arctan2(e[:, 1], e[:, 0]))), 2, mode="wrap"))
        v = gaussian_filter1d(np.array(lap["v"], float), 3)
        u = (lap["start"] + np.array(lap["s"])) / length * n
        off = []
        for i in range(12, len(v) - 12):
            if v[i] == v[i - 12:i + 13].min() and v[i] < 260:
                w = np.arange(-25, 26)
                off.append(float(w[bend[(int(u[i]) + w) % n].argmax()] * length / n))
        shift = float(np.median(off))
        print(f"  speed dips are {np.round(off).tolist()} m from the corners; moving the lap {shift:+.0f} m")
    r1 = lambda a, d=2: np.round(a, d).tolist()  # noqa: E731
    dst = PUBLIC / "survey"
    dst.mkdir(exist_ok=True)
    data = dict(x=r1(sx[:, 0]), z=r1(sx[:, 1]), y=r1(y + lift), half=r1(half * s), slope=r1(slope, 3), line=r1(line), reach=REACH, shift=round(shift, 1),
                kerb=[r1(smooth(a, 3, 0), 1) for a in out["kerb"]], wall=[r1(a * s, 1) for a in out["wall"]], kind=[a.tolist() for a in out["kind"]],
                wire=[a.tolist() for a in out["wire"]], tree=[r1(a, 0) for a in out["tree"]], drop=[r1(a, 1) for a in out["drop"]],
                stands=boxes["stand"], pits=boxes["pit"], over=cross, bank=bank)
    (dst / f"{cid}.json").write_text(json.dumps(data, separators=(",", ":")))
    Image.fromarray(strip).save(dst / f"{cid}.png", optimize=True)
    print(f"{cid}: half width {half.min():.1f}-{half.max():.1f} m, kerbs {sum((a > 0.4).sum() for a in out['kerb'])*length/n:.0f} m, barriers {np.percentile(out['wall'], [5, 50, 95]).round(1)} m,"
          f" slope {slope.min():.3f}..{slope.max():.3f}, moved from old centre {np.hypot(*(sx-P).T).mean():.1f} m (most {np.hypot(*(sx-P).T).max():.1f}), new length {dist[-1]:.0f}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
