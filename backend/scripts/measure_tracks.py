"""Measure the reference circuits that bring_track.py keeps on this computer.

The site draws its own tracks. This reads the reference model like a laser survey: it drops rays on it
every half metre and writes down numbers only: ground height and kind, painted lines, every kerb with its
profile and colours, barriers, fences, buildings, trees and posts. No models, pictures or logos are copied.

    python backend/scripts/measure_tracks.py monza,spa-francorchamps      # or: all
    python backend/scripts/measure_tracks.py all list                     # only list the ground materials

Reads frontend/public/local/tracks/<id>, writes frontend/public/survey/<id>.bin (see `pack`).
"""
import gzip
import io
import json
import re
import struct
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import grey_closing, binary_closing, binary_dilation, binary_erosion, binary_fill_holes, distance_transform_edt, gaussian_filter, gaussian_filter1d, label, median_filter
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts.place_laps import lap_on  # noqa: E402

PUBLIC = Path(__file__).parents[2] / "frontend/public"
LOCAL = PUBLIC / "local/tracks"
NEAR = 110.0  # metres beside the lap that are read at all

TREE = re.compile(r"tree|palm|leaf|foliage|acacia|cypress|hedge|bush|branch|albero|conifer|pine\b|shrub|_fo$", re.I)
WIRE = re.compile(r"fence(?!.*(conc|base|post|pole|frame|unit|wall))|wire|\bnet\b|catchf|mesh\b|cable|railing", re.I)
DECAL = re.compile(r"groove|skid|marble|rubber|(?<!pit)dirt|shadow|transition|sporco|\bwet\b|glass|lens|stain(?!less)|overlay|trail|decals?\b|terraindecal|lightbulb|glow", re.I)


class Model:
    """Triangles of the reference near the lap, with their materials."""

    def __init__(self, cid):
        d = LOCAL / cid
        self.t = t = json.loads((d / "track.json").read_text())
        self.line = np.c_[t["x"], t["y"], t["z"]]
        raw, self.pics = np.memmap(d / "shapes.bin", np.uint8, "r"), np.memmap(d / "pictures.bin", np.uint8, "r")
        tree, V, U, M = cKDTree(self.line[:, [0, 2]]), [], [], []
        for m, nv, ni, o, *_ in t["blocks"]:
            v = np.frombuffer(raw, "<f4", nv * 3, o).reshape(-1, 3)
            i = np.frombuffer(raw, "<u4", ni, o + nv * 24).reshape(-1, 3)
            c = np.array([v[:, 0].min() + v[:, 0].max(), v[:, 2].min() + v[:, 2].max()]) / 2
            r = np.hypot(np.ptp(v[:, 0]), np.ptp(v[:, 2])) / 2
            if tree.query(c)[0] > r + NEAR:
                continue
            p = v[i]
            g = p[:, :, [0, 2]].mean(1)
            far = tree.query(g, distance_upper_bound=NEAR + 60)[0]
            size = np.sqrt(((p[:, :, [0, 2]] - g[:, None]) ** 2).sum(2).max(1))
            ok = far < NEAR + np.minimum(size, 60)
            uv = np.frombuffer(raw, "<f4", nv * 2, o + nv * 12).reshape(-1, 2)
            V.append(p[ok]); U.append(uv[i[ok]]); M.append(np.full(ok.sum(), m, "i2"))  # noqa: E702
        self.v, self.uv, self.m = np.concatenate(V), np.concatenate(U), np.concatenate(M)
        e = np.cross(self.v[:, 1] - self.v[:, 0], self.v[:, 2] - self.v[:, 0])
        self.area = np.linalg.norm(e, axis=1) / 2
        self.up = np.abs(e[:, 1]) / np.maximum(self.area * 2, 1e-9)
        self.mats, self.seen, self.lit = t["mats"], {}, {}

    def picture(self, m, cap=128, slot="Diffuse"):
        """Colours of a material as display values 0 to 1 with alpha, at most `cap` pixels wide."""
        k = (m, cap, slot)
        if k not in self.seen:
            q = self.t["pics"].get(self.mats[m]["tex"].get(slot))
            a = np.full((1, 1, 4), 0.5, "f4")
            if q:
                kind, w, h, o, sizes = q
                for j, n in enumerate(sizes):
                    if max(w, h) <= cap or j == len(sizes) - 1 or min(w, h) <= 4:
                        break
                    o, w, h = o + n, max(1, w // 2), max(1, h // 2)
                b = bytes(self.pics[o:o + n])
                four = {"dxt1": b"DXT1", "dxt3": b"DXT3", "dxt5": b"DXT5", "bc7": b"DX10", "bc5": b"ATI2"}[kind]
                head = b"DDS " + struct.pack("<7I", 124, 0x1007, h, w, n, 0, 1) + bytes(44) + struct.pack("<2I", 32, 4) + four + bytes(20) + struct.pack("<I", 0x1000) + bytes(16)
                if kind == "bc7":
                    head += struct.pack("<5I", 98, 3, 0, 1, 0)
                try:
                    a = np.asarray(Image.open(io.BytesIO(head + b)).convert("RGBA"), "f4") / 255
                except Exception as e:
                    print("   picture not read", self.mats[m]["name"], kind, w, h, e)
            self.seen[k] = a
        return self.seen[k]

    def gain(self, m):
        """How bright the material's light settings show its picture, on display values."""
        p, layered = self.mats[m]["p"], "Multilayer" in self.mats[m]["shader"]
        k = (p.get("ksAmbient", 0.35) + p.get("ksDiffuse", 0.3)) / 0.62
        return min(3.3 if layered else 1.34, max(0.43, k if k > 1 and layered else k ** 0.68))

    def bright(self, m):
        """How strongly the material's own light settings show its picture."""
        if m in self.lit:
            return self.lit[m]
        mt, p = self.mats[m], self.mats[m]["p"]
        k = np.full(3, self.gain(m))
        if "Multilayer" in mt["shader"]:  # four small pictures mixed by a mask, times the large one
            mask = self.picture(m, 16, "Mask").mean((0, 1)) if "Mask" in mt["tex"] else np.array([1, 0, 0, 0])
            mix = sum(mask[j] * self.picture(m, 16, "Detail" + c)[..., :3].mean((0, 1)) ** 2.2 for j, c in enumerate("RGBA") if "Detail" + c in mt["tex"])
            if np.ndim(mix):
                k = k * mix ** (1 / 2.2) * p.get("magicMult", 1)
        elif "MultiMap" in mt["shader"] and p.get("useDetail") and "Detail" in mt["tex"]:
            a = self.picture(m, 16)[..., 3].mean()
            k = k * (self.picture(m, 16, "Detail")[..., :3].mean((0, 1)) * (1 - a) + a)
        self.lit[m] = k
        return k

    def mixed(self, m, uv):
        """A layered material's colour at picture coordinates: its large picture times whichever small ones the mask shows there."""
        mt = self.mats[m]
        mask = self.picture(m, 256, "Mask")
        h, w = mask.shape[:2]
        t = np.nan_to_num(uv % 1.0)
        a = mask[np.minimum((t[:, 1] * h).astype(int), h - 1), np.minimum((t[:, 0] * w).astype(int), w - 1)]
        mix = sum(a[:, j:j + 1] * self.picture(m, 16, "Detail" + c)[..., :3].mean((0, 1)) ** 2.2 for j, c in enumerate("RGBA") if "Detail" + c in mt["tex"])
        return mix ** (1 / 2.2) * mt["p"].get("magicMult", 1) * self.gain(m)

    def colour(self, tri, xz, cap=128, uv=None):
        """Colour of each triangle at a ground position (or at its middle)."""
        out, own = np.zeros((len(tri), 4), "f4"), uv
        uv = self.uv[tri] if own is None else own
        if own is not None:
            pass
        elif xz is None:
            uv = uv.mean(1)
        else:
            a, b, c = (self.v[tri, k][:, [0, 2]] for k in range(3))
            den = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
            den = np.where(np.abs(den) < 1e-9, 1e-9, den)
            q = xz - a
            u = (q[:, 0] * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * q[:, 1]) / den
            w = ((b[:, 0] - a[:, 0]) * q[:, 1] - q[:, 0] * (b[:, 1] - a[:, 1])) / den
            uv = uv[:, 0] + (uv[:, 1] - uv[:, 0]) * u[:, None] + (uv[:, 2] - uv[:, 0]) * w[:, None]
        mt = self.m[tri]
        for m in np.unique(mt):
            k, pic = mt == m, self.picture(int(m), cap)
            h, w = pic.shape[:2]
            t = np.nan_to_num(uv[k] % 1.0)
            out[k] = pic[np.minimum((t[:, 1] * h).astype(int), h - 1), np.minimum((t[:, 0] * w).astype(int), w - 1)]
            mt_ = self.mats[int(m)]
            layered = "Multilayer" in mt_["shader"] and "Mask" in mt_["tex"] and any("Detail" + c in mt_["tex"] for c in "RGBA")
            out[k, :3] *= self.mixed(int(m), uv[k]) if layered else self.bright(int(m))
        return out


def cast(P, tri, cell=1.0, most=2_500_000):
    """Drop a ray through every point (x, z). Returns (point, triangle, height) for every surface it meets."""
    lo = np.minimum(P.min(0), tri[:, :, [0, 2]].min((0, 1))) - 1
    wide = int((max(P[:, 1].max(), tri[:, :, 2].max()) - lo[1]) / cell) + 3
    key = lambda q: (np.floor((q[..., 0] - lo[0]) / cell).astype(np.int64)) * wide + np.floor((q[..., 1] - lo[1]) / cell).astype(np.int64)  # noqa: E731
    order = np.argsort(key(P), kind="stable")
    S = P[order]
    cells, first, count = np.unique(key(S), return_index=True, return_counts=True)
    T = tri[:, :, [0, 2]].astype(np.float64)
    a0, a1 = T.min(1), T.max(1)
    i0, i1 = np.floor((a0 - lo) / cell).astype(np.int64), np.floor((a1 - lo) / cell).astype(np.int64)
    n = i1 - i0 + 1
    total = n[:, 0] * n[:, 1]
    out = []
    edges = np.r_[0, np.searchsorted(np.cumsum(total), np.arange(most, total.sum() + most, most), "left") + 1]
    edges = np.unique(np.minimum(edges, len(tri)))
    if edges[-1] != len(tri):
        edges = np.r_[edges, len(tri)]
    for a, b in zip(edges, edges[1:]):
        c = total[a:b]
        t = np.repeat(np.arange(a, b), c)
        j = np.arange(len(t)) - np.repeat(np.cumsum(c) - c, c)
        k = (i0[t, 0] + j // n[t, 1]) * wide + i0[t, 1] + j % n[t, 1]
        at = np.searchsorted(cells, k)
        at[at == len(cells)] = 0
        hit = cells[at] == k
        t, at = t[hit], at[hit]
        c = count[at]
        for x, y in _parts(c, most * 2):
            cc = c[x:y]
            tt = np.repeat(t[x:y], cc)
            p = np.repeat(first[at[x:y]], cc) + np.arange(len(tt)) - np.repeat(np.cumsum(cc) - cc, cc)
            q = S[p]
            keep = ((q >= a0[tt] - 1e-4) & (q <= a1[tt] + 1e-4)).all(1)
            tt, p, q = tt[keep], p[keep], q[keep]
            A, B, C = T[tt, 0], T[tt, 1], T[tt, 2]
            den = (B[:, 0] - A[:, 0]) * (C[:, 1] - A[:, 1]) - (C[:, 0] - A[:, 0]) * (B[:, 1] - A[:, 1])
            ok = np.abs(den) > 1e-9
            den = np.where(ok, den, 1)
            q = q - A
            u = (q[:, 0] * (C[:, 1] - A[:, 1]) - (C[:, 0] - A[:, 0]) * q[:, 1]) / den
            v = ((B[:, 0] - A[:, 0]) * q[:, 1] - q[:, 0] * (B[:, 1] - A[:, 1])) / den
            ok &= (u >= -1e-4) & (v >= -1e-4) & (u + v <= 1.0001)
            tt, p, u, v = tt[ok], p[ok], u[ok], v[ok]
            y_ = tri[tt, 0, 1] + u * (tri[tt, 1, 1] - tri[tt, 0, 1]) + v * (tri[tt, 2, 1] - tri[tt, 0, 1])
            out.append((order[p].astype("i4"), tt.astype("i4"), y_.astype("f4")))
    if not out:
        return np.zeros(0, "i4"), np.zeros(0, "i4"), np.zeros(0, "f4")
    return tuple(np.concatenate(q) for q in zip(*out))


def _parts(c, most):
    s = np.cumsum(c)
    a = 0
    while a < len(c):
        b = max(a + 1, int(np.searchsorted(s, (s[a - 1] if a else 0) + most, "right")))
        yield a, b
        a = b


def layers(n, p, t, y, K=10):
    """Hits as arrays [point, layer], highest first; empty places hold -inf and -1."""
    o = np.lexsort((-y, p))
    p, t, y = p[o], t[o], y[o]
    c = np.bincount(p, minlength=n)
    r = np.arange(len(p)) - np.repeat(np.cumsum(c) - c, c)
    ok = r < K
    Y, T = np.full((n, K), -np.inf, "f4"), np.full((n, K), -1, "i4")
    Y[p[ok], r[ok]], T[p[ok], r[ok]] = y[ok], t[ok]
    return Y, T


class Base:
    """The line everything is measured from: the racing line, evened out, one point per metre."""

    def __init__(self, line, slope):
        q = np.vstack([line, line[:1]])
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(q[:, [0, 2]], axis=0).T))]
        self.n = n = int(round(d[-1]))
        s = np.arange(n) * d[-1] / n
        x, y, z = (np.interp(s, d, q[:, k]) for k in range(3))
        self.x, self.z = (gaussian_filter1d(a, 6, mode="wrap") for a in (x, z))
        sl = np.interp(s, d, np.r_[slope, slope[0]])
        dx, dz = np.roll(self.x, -1) - np.roll(self.x, 1), np.roll(self.z, -1) - np.roll(self.z, 1)
        le = np.hypot(dx, dz)
        self.nx, self.nz = -dz / le, dx / le
        # Height where this line runs, from the racing line beside it.
        self.y = y - sl * ((x - self.x) * self.nx + (z - self.z) * self.nz)
        self.step = d[-1] / n

    def at(self, s, lat):
        """World x, z for a place along (in points) and across (metres to the right)."""
        s = np.asarray(s, float)
        i = np.floor(s).astype(int)
        f = s - i
        g = lambda a: a[i % self.n] * (1 - f) + a[(i + 1) % self.n] * f  # noqa: E731
        return np.stack([g(self.x) + g(self.nx) * lat, g(self.z) + g(self.nz) * lat], -1)

    def height(self, s):
        return np.interp(s, np.arange(self.n), self.y, period=self.n)


def role(m):
    """What a material can be, before looking at where it lies."""
    n, sh = m["name"], m["shader"]
    if sh == "ksGrass":
        return "none"
    if sh == "ksTree" or (TREE.search(n) and not re.search("street|grass_|tree_?line_?w", n, re.I)):
        return "tree"
    if sh == "ksFlags":
        return "flag"
    if (m["blend"] or m["test"]) and WIRE.search(n):
        return "wire"
    if (DECAL.search(n) and "Multilayer" not in sh) or sh == "ksPerPixelAlpha":
        return "decal"
    return "solid"


def march(M, B, rows, lats, use):
    """Follow the ground outwards from the road. Returns height and triangle for every row and place across."""
    R, C = len(rows), len(lats)
    s, l = np.repeat(rows, C), np.tile(lats, R)
    P = B.at(s, l)
    ids = np.nonzero(use)[0]
    p, t, y = cast(P, M.v[ids])
    p, t, y = solid_hits(M, p, ids[t], y, P)
    Y, T = layers(R * C, p, t, y)
    Y, T = Y.reshape(R, C, -1), T.reshape(R, C, -1)
    H, W = np.full((R, C), np.nan, "f4"), np.full((R, C), -1, "i4")
    mid = int(np.argmin(np.abs(lats)))
    r = np.arange(R)
    y0 = B.height(rows)
    # On the road itself, look for the surface nearest the lap's own height.
    q = np.where(np.abs(Y[:, mid] - y0[:, None]) < 0.6, Y[:, mid], -np.inf)
    k = q.argmax(1)
    ok = np.isfinite(q[r, k])
    H[ok, mid], W[ok, mid] = q[ok, k[ok]], T[ok, mid, k[ok]]
    y0 = np.where(ok, H[:, mid], y0)
    for way in (1, -1):
        last, gap = y0.copy(), np.zeros(R)
        c = mid + way
        while 0 <= c < C:
            d = abs(lats[c] - lats[c - way])
            up, down = 0.16 + d * 0.9 + np.minimum(gap, 4) * 0.45, 0.5 + d * 1.4 + gap * 0.8
            q = np.where((Y[:, c] < (last + up)[:, None]) & (Y[:, c] > (last - down)[:, None]), Y[:, c], -np.inf)
            k = q.argmax(1)
            ok = np.isfinite(q[r, k])
            H[ok, c], W[ok, c] = q[ok, k[ok]], T[ok, c, k[ok]]
            last = np.where(ok, H[:, c], last)
            gap = np.where(ok, 0, gap + d)
            c += way
    return H, W



# ---- what the ground is
KERB = re.compile(r"kerb|curb(?!_?strip)|rumble|rmbl|^RMB|RMBGA|grille?\b", re.I)
NOT_KERB = re.compile(r"BAK_KERB_A|shader_curb|kerb_ends?$", re.I)
PAINT = re.compile(r"line(?!r|_?tree)|material #190|track_shader_details|decal3|lineas|markings|ROAD_MARKS|STRP|grid|start.?pos|track_decals|road.?marks|_cracks", re.I)
GRASS = re.compile(r"grass|^top|^grs|astro|turf|hillside|hills|terrain|infield|_rug|mex_pitch|sat$|cover_a|carpet1$|brd|borders?1?$|edges?1?$|bordini", re.I)
STONE = re.compile(r"sand|gravel|grvl|grav", re.I)
WATER = re.compile(r"water|\bsea\b|swimming", re.I)
LOGO = re.compile(r"Ground(T|Sta)|Section20|spons|logo|carpet|rolex|heineken|aramco|allianz|portugal|\baram\b|etihad|FrontColor|signs ", re.I)
OBJECT = re.compile(r"wall(?!tarmac)|barrier|guard|armco|grail|rails?\b|tyre|tecpro|techpro|safer|jersey|build|stand(?!ing)|truck|\bcar_|cars\b|vehicle|_veh_|crane|tent|marquee|forklift|portacabin|tribune|plane|boat|yacht|people|gente|crowd|seats?|signs \d|light|pole|metal|plaster|roof|muro|muretto|floor_grunge|collision", re.I)
RAIL, TYRE, FOAM = re.compile(r"armco|guard|grail|gaurd|rails?\b|rail0?\d|railing|^metals1?$", re.I), re.compile(r"tyre|tire", re.I), re.compile(r"te[ck]h?_?pro|soft_?barrier|foam|Nuove_Barriere", re.I)
WALL = re.compile(r"wall|cmwl|conc|jersey|safer|barrier|muro|muretto|block|bollard|twall|board|banner|publi|signs? ?|adv|spons", re.I)
SEAT = re.compile(r"seat|crowd|gente|people|sedute|tribune|gstand|grandstand|gradas|stadium_[ab]|stand\w*_stairs|standings\d|^aa_[13]$|stand_[ab]|g_?stands?", re.I)
HARD, TURF, PIT, SEA = 0, 1, 2, 3
SPAN, ACROSS, ALONG = 48.0, 0.125, 0.5  # the unrolled ground: metres each side, and its two steps


def surface(name):
    """0 hard, 1 grass, 2 gravel, 3 water, 4 kerb, 5 paint, 9 not ground."""
    if KERB.search(name) and not NOT_KERB.search(name):
        return 4
    if WATER.search(name):
        return SEA
    if OBJECT.search(name) and not re.search(r"terrain|SUZUKASTAND|ground|asph|tarmac(?!_?wall)|^road_", name, re.I):
        return 9
    if name in ("apsh-shader2", "TRANSITIONS_PIT") or PAINT.search(name) and not re.search("runoff|asph", name, re.I):
        return 5
    if STONE.search(name) and not re.search(r"grass|bordini|brd|border", name, re.I):
        return PIT
    if GRASS.search(name) and not re.search(r"flag|track|sponsor|desktop", name, re.I):
        return TURF
    return HARD


class Palette:
    """A short list of flat colours, each with its kind of surface."""

    def __init__(self, most=250):
        self.rows, self.most = [], most

    def add(self, kind, rgb):
        rgb = np.clip(np.nan_to_num(rgb), 0, 1) * 255
        near = [(np.abs(np.array(r[1:]) - rgb).sum(), i) for i, r in enumerate(self.rows) if r[0] == kind]
        if near and (min(near)[0] < (8 if kind == HARD else 14 if kind < 6 else 24) or len(self.rows) >= self.most):
            return min(near)[1]
        self.rows.append([int(kind), *(int(round(c)) for c in rgb)])
        return len(self.rows) - 1

    def many(self, kind, rgb, k=14, gap=0.17, hue=0.0):
        """Reduce many colours to at most k entries. Returns an entry for each."""
        q = np.clip(np.round(np.clip(rgb, 0, 1) * 255 / 10), 0, 25).astype(int)
        code = q @ [676, 26, 1]
        u, inv, c = np.unique(code, return_inverse=True, return_counts=True)
        cols = np.array([rgb[inv == i].mean(0) if c[i] < 5000 else rgb[np.nonzero(inv == i)[0][:5000]].mean(0) for i in range(len(u))])
        kept, to = [], np.zeros(len(u), int)
        for i in np.argsort(-c):
            d = np.abs(np.array(kept) - cols[i]).sum(1) + hue * np.maximum(0, np.abs(np.ptp(kept, axis=1) - np.ptp(cols[i])) - 0.18) if kept else np.array([9])
            if d.min() > gap and len(kept) < k:
                kept.append(cols[i])
                to[i] = len(kept) - 1
            else:
                to[i] = d.argmin()
        ids = np.array([self.add(kind, c) for c in kept])
        return ids[to][inv]


def solid_hits(M, p, t, y, P, cut=0.4, cap=512):
    """Leave out rays that pass through a hole in a cut-out picture."""
    holed = np.array([bool(m["test"] or (m["blend"] and "Multilayer" not in m["shader"])) for m in M.mats])[M.m[t]]
    if holed.any():
        k = np.nonzero(holed)[0]
        bad = M.colour(t[k], P[p[k]], cap)[:, 3] < cut
        keep = np.ones(len(t), bool)
        keep[k[bad]] = False
        return p[keep], t[keep], y[keep]
    return p, t, y


def nearest_fill(a, bad):
    i = distance_transform_edt(bad, return_distances=False, return_indices=True)
    return a[tuple(i)]


def ground(M, B, kinds, roles, pal):
    """The unrolled ground: height and palette entry for every half metre along and eighth of a metre across."""
    lats = np.arange(-SPAN, SPAN + 1e-6, ACROSS)
    rows = np.arange(0, B.n, ALONG)
    use = (np.isin(roles, ["solid"]) & (kinds != 9))[M.m] & (M.up > 0.25)
    H, W = np.zeros((len(rows), len(lats)), "f4"), np.zeros((len(rows), len(lats)), "i4")
    mids = (M.v[:, :, 0].mean(1), M.v[:, :, 2].mean(1))
    size = np.sqrt(((M.v[:, :, [0, 2]] - np.stack(mids, 1)[:, None]) ** 2).sum(2).max(1))
    step = 1500
    for a in range(0, len(rows), step):
        r = rows[a:a + step]
        c = B.at(r, 0)
        lo, hi = c.min(0) - SPAN - 2, c.max(0) + SPAN + 2
        near = use & (mids[0] > lo[0] - size) & (mids[0] < hi[0] + size) & (mids[1] > lo[1] - size) & (mids[1] < hi[1] + size)
        H[a:a + step], W[a:a + step] = march(M, B, r, lats, near)
    got = W >= 0
    mt = np.where(got, M.m[np.maximum(W, 0)], 0)
    kd = np.where(got, kinds[mt], -1)
    base = np.isin(kd, [HARD, TURF, PIT, SEA])
    out = np.zeros(H.shape, "i2")
    P = B.at(np.repeat(rows, len(lats)), np.tile(lats, len(rows))).reshape(*H.shape, 2)
    for m in np.unique(mt[base]):
        k = base & (mt == m)
        pic, kind, name = M.picture(int(m), 32), int(kinds[m]), M.mats[m]["name"]
        solid = pic[pic[..., 3] > 0.3] if M.mats[m]["test"] and (pic[..., 3] > 0.3).any() else pic.reshape(-1, 4)
        c = solid[:, :3].mean(0) * M.bright(int(m))
        small = M.picture(int(m), 16)[..., :3]
        varied = np.ptp(small - small.mean(2, keepdims=True), axis=(0, 1)).max() > 0.16 or small.mean(2).std() > 0.12
        layered = "Multilayer" in M.mats[m]["shader"] and "Mask" in M.mats[m]["tex"]
        if layered and kind in (TURF, PIT) and k.sum() > 300:
            out[k] = pal.many(kind, M.colour(W[k], P[k], 512)[:, :3], 5, 0.26)
        elif kind == HARD and varied and k.sum() > 300 and not LOGO.search(name) and "tarmac" not in name.lower()[:6]:
            out[k] = pal.many(kind, M.colour(W[k], P[k], 512 if name == "flat panel" else 64)[:, :3])
        else:
            out[k] = pal.add(kind, c)
    # Specks smaller than about a square metre and a half are wear, not a surface.
    lettered = np.isin(mt, [m for m, q in enumerate(M.mats) if LOGO.search(q["name"]) or q["name"] == "flat panel"])
    for e in np.unique(out[base]):
        lab, n = label(base & ~lettered & (out == e))
        if n:
            few = np.bincount(lab.ravel(), minlength=n + 1) < 20
            few[0] = False
            base &= ~few[lab]
    # Under kerbs and paint, and in small gaps, the ground carries on from beside them.
    out = nearest_fill(out, ~base)
    # Twice as fine along, with the steps along slanting edges evened out.
    fine = np.repeat(out, 2, 0)
    best, won = np.zeros(fine.shape, "f4"), fine.copy()
    for e in np.unique(fine):
        a = fine == e
        r0, r1 = np.nonzero(a.any(1))[0][[0, -1]]
        c0, c1 = np.nonzero(a.any(0))[0][[0, -1]]
        box = slice(max(0, r0 - 5), r1 + 6), slice(max(0, c0 - 8), c1 + 9)
        g = gaussian_filter(a[box].astype("f4"), (1.5, 2.6), mode="nearest", truncate=3)
        k = g > best[box]
        best[box][k], won[box][k] = g[k], e
    out = won
    bump = ~np.isin(kd, [HARD, TURF, PIT, SEA, 5])
    Y = np.where(bump, np.nan, H)
    x = np.arange(len(lats))
    for r in np.nonzero(bump.any(1))[0]:
        ok = ~bump[r]
        Y[r] = np.interp(x, x[ok], H[r][ok]) if ok.any() else B.height(rows[r])
    wide = got.reshape(-1)
    for r in pal.rows:
        if r[0] == SEA and sum(r[1:]) < 120:
            r[1:] = [30, 62, 74]
    return dict(rows=rows, lats=lats, H=H, Y=Y, W=W, kd=kd, what=out, P=P, seen=float(wide.mean()))


def limits(B, G):
    """How far the unrolled ground reaches each side before it belongs to another part of the lap."""
    tree = cKDTree(np.c_[B.x, B.z, 3 * B.y])
    L = np.arange(1, SPAN + 0.1, 1.0)
    out = np.zeros((2, B.n), "f4")
    s = np.arange(B.n)
    flat = cKDTree(np.c_[B.x, B.z])
    for j, g in enumerate((-1, 1)):
        P = B.at(np.repeat(s, len(L)), np.tile(L * g, B.n))
        i = tree.query(np.c_[P, np.repeat(3 * B.y, len(L))])[1].reshape(B.n, -1)
        d = np.abs(i - s[:, None])
        ok = np.minimum(d, B.n - d) <= 3
        out[j] = np.where(ok.all(1), SPAN, np.maximum(1.5, ok.argmin(1) + 0.75))
    # A hillside road high above another part of the lap: its sheet must end before it hangs over the road below.
    for j, g in enumerate((-1, 1)):
        d, i = flat.query(B.at(np.repeat(s, len(L)), np.tile(L * g, B.n)))
        d, i = d.reshape(B.n, -1), i.reshape(B.n, -1)
        a = np.abs(i - s[:, None])
        bad = (d < 11) & (np.minimum(a, B.n - a) > 80) & (B.y[:, None] - B.y[i] > 3) & (L > 7)
        out[j] = np.where(bad.any(1), np.minimum(out[j], np.maximum(4, bad.argmax(1) + 0.5)), out[j])
    # A road crossing over another: stop at the edge of the bridge.
    for i in range(B.n):
        for q in flat.query_ball_point([B.x[i], B.z[i]], 34):
            if min(abs(q - i), B.n - abs(q - i)) > 80 and B.y[i] - B.y[q] > 3.5:
                r = min(len(G["rows"]) - 1, int(i / ALONG))
                mid = len(G["lats"]) // 2
                for j, g in enumerate((-1, 1)):
                    a = G["W"][r, mid:] if g > 0 else G["W"][r, mid::-1]
                    h = G["H"][r, mid:] if g > 0 else G["H"][r, mid::-1]
                    bad = (a < 0) | (np.abs(np.nan_to_num(h) - B.y[i]) > 2.2)
                    out[j][i] = min(out[j][i], max(4.0, bad.argmax() * ACROSS - 0.25 if bad.any() else SPAN))
                break
    return out


# ---- ribbons: painted lines and kerbs
def chains(mask, least, split=False):
    """Follow each painted or raised band along the road. Gives (first row, left edges, right edges)."""
    live, done = [], []
    pad = np.zeros((mask.shape[0], 1), bool)
    d = np.diff(np.concatenate([pad, mask, pad], 1).astype("i1"), axis=1)
    R0, C0 = np.nonzero(d == 1)
    R1, C1 = np.nonzero(d == -1)
    at = np.searchsorted(R0, np.arange(mask.shape[0] + 1))
    for r in range(mask.shape[0] + 1):
        runs = [(C0[i], C1[i]) for i in range(at[r], at[r + 1])] if r < mask.shape[0] else []
        used, nxt = set(), []
        for ch in live:
            a, b = ch[1][-1], ch[2][-1]
            best = max(((min(b, y) - max(a, x), i) for i, (x, y) in enumerate(runs) if i not in used), default=(0, -1))
            if split and best[0] > 0 and abs((runs[best[1]][1] - runs[best[1]][0]) - (b - a)) > 6:
                best = (0, -1)  # a line meeting a bar across the road: two shapes, not one
            if best[0] > 0 and (best[0] > 0.35 * max(b - a, runs[best[1]][1] - runs[best[1]][0]) or b - a < 5):
                used.add(best[1])
                ch[1].append(runs[best[1]][0])
                ch[2].append(runs[best[1]][1])
                nxt.append(ch)
            else:
                done.append(ch)
        live = nxt + [[r, [x], [y]] for i, (x, y) in enumerate(runs) if i not in used]
    return [(r, np.array(a, float), np.array(b, float)) for r, a, b in done if len(a) >= least(np.mean(np.array(b) - np.array(a)))]


def steady(a, sig):
    """Smooth a series but leave its ends where they are."""
    if len(a) < 5:
        return a
    p = np.r_[2 * a[0] - a[1:9][::-1], a, 2 * a[-1] - a[-9:-1][::-1]] if len(a) > 9 else a
    q = gaussian_filter1d(p, sig, mode="nearest")
    return q[8:-8] if len(a) > 9 else q


def thin_out(cols, tol):
    """Rows worth keeping so that every column stays within tol of a straight line between them."""
    n = len(cols[0])
    A = np.stack(cols, 1) / np.array(tol)
    keep, todo = {0, n - 1}, [(0, n - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        f = (np.arange(a + 1, b) - a)[:, None] / (b - a)
        e = np.abs(A[a + 1:b] - (A[a] * (1 - f) + A[b] * f)).max(1)
        k = int(e.argmax())
        if e[k] > 1:
            keep.add(a + 1 + k)
            todo += [(a, a + 1 + k), (a + 1 + k, b)]
    return sorted(keep)


def bands(M, B, G, kinds, roles, which, tight, shift=0.0):
    """Fine raster of one kind of surface close to the road: triangle for each quarter metre by 8 cm."""
    rows, lats = np.arange(0, B.n, 0.25), np.arange(-24, 24.001, 0.08) + shift
    ids = np.nonzero(((kinds == which) & (roles == "solid"))[M.m] & (M.up > 0.12))[0]
    T, Y = np.full(len(rows) * len(lats), -1, "i4"), np.full(len(rows) * len(lats), -99.0, "f4")
    if len(ids):
        P = B.at(np.repeat(rows, len(lats)), np.tile(lats, len(rows)))
        # Only points near such triangles matter.
        lo = P.min(0)
        near = np.zeros(tuple(((P.max(0) - lo) // 4 + 3).astype(int)), bool)
        q = M.v[ids][:, :, [0, 2]]
        for f in ([1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3] * 3, [.5, .5, 0], [0, .5, .5], [.5, 0, .5]):
            c = ((np.einsum("k,ikd->id", f, q) - lo) // 4).astype(int)
            c = c[(c >= 0).all(1) & (c < near.shape).all(1)]
            near[c[:, 0], c[:, 1]] = True
        # Long pieces: every few metres of their edges as well.
        side = np.sqrt(((q - np.roll(q, 1, axis=1)) ** 2).sum(2)).max(1)
        for tri, cuts in ((q[(side > 9) & (side <= 60)], 17), (q[side > 60], 120)):
            for f in np.linspace(0, 1, cuts):
                for e in range(3) if len(tri) else ():
                    c = ((tri[:, e] * (1 - f) + tri[:, (e + 1) % 3] * f - lo) // 4).astype(int)
                    c = c[(c >= 0).all(1) & (c < near.shape).all(1)]
                    near[c[:, 0], c[:, 1]] = True
        near = binary_dilation(near, np.ones((3, 3)))
        c = ((P - lo) // 4).astype(int)
        k = np.nonzero(near[c[:, 0], c[:, 1]])[0]
        p, t, y = cast(P[k], M.v[ids])
        p, t = k[p], ids[t]
        p, t, y = solid_hits(M, p, t, y, P)
        ri, ci = np.minimum((p // len(lats)) // 2, len(G["rows"]) - 1), np.clip(np.round((lats[p % len(lats)] + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)
        h = np.nan_to_num(G["Y"][ri, ci], nan=1e9)
        ok = (y > h - tight[0]) & (y < h + tight[1])
        p, t, y = p[ok], t[ok], y[ok]
        over = np.array([0.02 * bool(m["blend"]) for m in M.mats])[M.m[t]]  # see-through paint lies on top of plain paint
        o = np.argsort(y + over, kind="stable")
        T[p[o]], Y[p[o]] = t[o], y[o]
    return rows, lats, T.reshape(len(rows), -1), Y.reshape(len(rows), -1)


# Tracks whose white lines are part of the road picture itself.
BAKED = {"silverstone": r"^asphalt$|asph_pitlane", "las-vegas": r"^TarmacDarkAC$", "madring": r"asphalt|Material_black"}


def baked(M, B, G, kinds, roles, what):
    """Find painted lines inside the road picture: much paler than the tarmac round them."""
    names = np.array([bool(re.search(what, m["name"])) for m in M.mats])
    own = np.where(names, 77, kinds)
    rows, lats, T, Y = bands(M, B, G, own, roles, 77, (0.12, 0.12))
    ok = np.nonzero(T.ravel() >= 0)[0]
    c = M.colour(T.ravel()[ok], B.at(rows[ok // len(lats)], lats[ok % len(lats)]), 2048)[:, :3]
    lum = np.zeros(T.size, "f4")
    lum[ok] = c.min(1)
    lum = lum.reshape(T.shape)
    mid = np.median(lum[T >= 0])
    line = lum > max(mid * 1.75, mid + 0.16)
    return rows, lats, np.where(line, T, -1), max(mid * 1.75, mid + 0.16)


def paint(M, B, G, kinds, roles, pal, cid=""):
    out, striped = [], np.full((int(np.ceil(B.n / 0.25)), 601), -1, "i4")
    rows, lats, T, _ = bands(M, B, G, kinds, roles, 5, (0.12, 0.12))
    # A second look 4 cm to the side catches lines thinner than the raster.
    T = np.maximum(T, bands(M, B, G, kinds, roles, 5, (0.12, 0.12), 0.04)[2])
    # Marks as dark as the tarmac are rubber, not paint.
    k = np.nonzero((T >= 0) & np.array([bool(m["test"]) for m in M.mats])[M.m[T]])
    if len(k[0]):
        dark = M.colour(T[k], B.at(rows[k[0]], lats[k[1]]), 2048)[:, :3].max(1) < 0.2
        T[k[0][dark], k[1][dark]] = -1
    jobs = [(rows, lats, T, 0.25)]
    if cid in BAKED:
        *look, mid_ = baked(M, B, G, kinds, roles, BAKED[cid])
        jobs.append((*look, 0.25))
    # The grid has thin bars across the road, so look closer there.
    s0 = M.t["gate"] / B.step
    close = np.arange(s0 - 260, s0 + 260, 0.07)
    P = B.at(np.repeat(close, len(lats)), np.tile(lats, len(close)))
    ids = np.nonzero(((kinds == 5) & (roles == "solid"))[M.m] & (M.up > 0.12))[0]
    lo, hi = P.min(0) - 1, P.max(0) + 1
    v = M.v[ids]
    ids = ids[(v[:, :, 0].max(1) > lo[0]) & (v[:, :, 0].min(1) < hi[0]) & (v[:, :, 2].max(1) > lo[1]) & (v[:, :, 2].min(1) < hi[1])]
    if len(ids):
        p, t, y = cast(P, M.v[ids])
        p, t, y = solid_hits(M, p, ids[t], y, P, 0.3, 2048)
        r = np.round(close[p // len(lats)] / ALONG).astype(int) % len(G["rows"])
        k = np.abs(y - G["Y"][r, np.clip(np.round((lats[p % len(lats)] + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)]) < 0.15
        F = np.full(len(P), -1, "i4")
        F[p[k]] = t[k]
        jobs.append((close, lats, F.reshape(len(close), -1), 0.07))
    if cid in BAKED:
        ids = np.nonzero((np.array([bool(re.search(BAKED[cid], m["name"])) for m in M.mats]) & (roles == "solid"))[M.m] & (M.up > 0.12))[0]
        v = M.v[ids]
        ids = ids[(v[:, :, 0].max(1) > lo[0]) & (v[:, :, 0].min(1) < hi[0]) & (v[:, :, 2].max(1) > lo[1]) & (v[:, :, 2].min(1) < hi[1])]
        F = np.full(len(P), -1, "i4")
        road = np.nonzero(np.abs(np.tile(lats, len(close))) < 11)[0]
        for part in np.array_split(road, 6) if len(ids) else []:
            p, t, y = cast(P[part], M.v[ids])
            p, t = part[p], ids[t]
            pale = M.colour(t, P[p], 8192)[:, :3].min(1) > mid_
            r = np.round(close[p // len(lats)] / ALONG).astype(int) % len(G["rows"])
            k = pale & (np.abs(y - G["Y"][r, np.clip(np.round((lats[p % len(lats)] + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)]) < 0.15)
            F[p[k]] = t[k]
        jobs.append((close, lats, F.reshape(len(close), -1), 0.07))
    for job, (rows, lats, T, dr) in enumerate(jobs):
        solid = T >= 0
        if dr > 0.1:  # worn paint: carry a line across holes shorter than a metre and a half
            solid = binary_closing(np.pad(solid, 4), np.ones((7, 3)))[4:-4, 4:-4] | solid
        for r, a, b in chains(solid, (lambda w: 2 if w > 8 else 6) if dr > 0.1 else (lambda w: 1 if w > 4 else 3), True):
            n = len(a)
            if dr < 0.1 and n * dr > 6:
                continue  # long lines are already in from the first pass
            if dr > 0.1 and n * dr <= 6 and (rows[r] - s0 + B.n / 2) % B.n - B.n / 2 > -260 and (rows[r] - s0 + B.n / 2) % B.n - B.n / 2 < 260:
                continue
            sig = 5 if n > 40 else 1
            l0, l1 = (steady(a, sig), steady(b, sig)) if n > 8 and dr > 0.1 else (a, b)
            if n > 40:
                # A narrow line sampled at 8 cm: its middle is right on average, and so is its width.
                mid, w = (l0 + l1) / 2, max(1.6, np.median(b - a))
                if w < 5:
                    l0, l1 = mid - w / 2, mid + w / 2
            x0, x1 = lats[0] + (l0 - 0.5) * 0.08, lats[0] + (l1 - 0.5) * 0.08
            c = np.clip(((a + b) / 2).astype(int), 0, len(lats) - 1)
            i = np.arange(n)[:: max(1, n // 60)]
            t = T[r + i, c[i]]
            ok = t >= 0
            if not ok.any():
                continue
            col = M.colour(t[ok], B.at(rows[r + i[ok]], lats[c[i[ok]]]), 512)[:, :3]
            strong = np.ptp(col, axis=1) > 0.12
            if job == 0 and n > 16 and np.median(b - a) > 6 and np.median(b - a) < 45 and 0.15 < strong.mean() < 0.9:
                for q in range(n):  # blocks of two colours along the road: a flat kerb
                    x, y = int(a[q]), int(b[q])
                    striped[(r + q) % len(striped), x:y] = T[r + q, x:y]
                continue
            if dr > 0.1 and n > 8 and np.median(b - a) < 4:
                # A line about as thin as the raster: look right across it and keep its solid middle.
                e = np.linspace(-0.08, 0.08, 9)
                at_ = B.at(np.repeat(rows[r + i[ok]], 9), (np.repeat(lats[c[i[ok]]], 9) + np.tile(e, ok.sum())))
                q = M.colour(np.repeat(t[ok], 9), at_, 2048)
                q = q[q[:, 3] >= np.percentile(q[:, 3], 80)]
                col = np.r_[col, q[:, :3]]
                col = np.percentile(col, 90, axis=0)
                if M.mats[int(M.m[t[ok][0]])]["test"] and col.mean() > 0.22:  # darker than that is a tyre mark
                    col = col * max(1, 0.68 / max(col.mean(), 0.25))
            else:
                col = np.percentile(col, 75 if n > 8 else 50, axis=0)
            if col.max() < (0.3 if dr > 0.1 else 0.2):
                continue
            k = thin_out([x0, x1], [0.03, 0.03])
            # Each row stands for the strip of road around it.
            if n == 1:
                k = [0, 0]
            along = np.array([rows[r] + q * dr for q in k])
            along[0] -= dr / 2
            along[-1] += dr / 2
            out.append([pal.add(5, col), np.round(along, 2).tolist(), np.round(x0[k], 2).tolist(), np.round(x1[k], 2).tolist()])
    return out, striped


LANES = 4


def kerbs(M, B, G, kinds, roles, pal, striped):
    """Every kerb: where it starts and ends, both edges, its height across, and its painted blocks."""
    rows, lats, T, Y = bands(M, B, G, kinds, roles, 4, (0.15, 0.5))
    k = (T < 0) & (striped[:len(rows), :T.shape[1]] >= 0)
    r, c = np.nonzero(k)
    T[k] = striped[r, c]
    Y[k] = G["Y"][np.minimum(r // 2, len(G["rows"]) - 1), np.clip(np.round((lats[c] + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)] + 0.01
    # Some kerbs are single blocks with painted road showing between them.
    mask = binary_closing(np.pad(T >= 0, 8), np.ones((11, 3)))[8:-8, 8:-8] | (T >= 0)
    flat = np.array([r[1:] for r in pal.rows]) / 255
    out = []
    parts = []
    for r, a, b in chains(mask, lambda w: 8):
        # A kerb may run on as a hair-thin strip: keep only the stretches with some width.
        lab, n = label(binary_closing(np.pad(b - a > 3, 4), np.ones(5))[4:-4])
        for q in range(1, n + 1):
            k = np.nonzero(lab == q)[0]
            if len(k) >= 12:
                parts.append((r + k[0], a[k], b[k]))
    for r, a, b in parts:
        n = len(a)
        if sum((T[r + q, int(a[q]):int(b[q])] >= 0).any() for q in range(n)) < 9:
            continue  # a drain cover or a short scrap
        l0, l1 = steady(a, 3), steady(b, 3)
        x0, x1 = lats[0] + (l0 - 0.5) * 0.08, lats[0] + (l1 - 0.5) * 0.08
        if np.median(x1 - x0) < 0.2:
            continue
        ri = np.minimum((r + np.arange(n)) // 2, len(G["rows"]) - 1)
        prof = np.zeros((n, 7), "f4")
        for j, f in enumerate(np.linspace(0, 1, 7)):
            c = np.clip(np.round(a + (b - 1 - a) * f).astype(int), 0, len(lats) - 1)
            y = np.where(T[r + np.arange(n), c] >= 0, Y[r + np.arange(n), c], np.nan)
            g = G["Y"][ri, np.clip(np.round((lats[c] + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)]
            d = y - g
            ok = np.isfinite(d)
            d = np.interp(np.arange(n), np.nonzero(ok)[0], d[ok]) if ok.any() else np.zeros(n)
            prof[:, j] = steady(median_filter(d, 5, mode="nearest"), 1.5)
        keep = thin_out([x0, x1, *prof.T], [0.04, 0.04] + [0.012] * 7)
        # Colours along four lanes, read every 6 cm.
        fine = np.arange(0, (n - 1) * 0.25 + 1e-6, 0.0625)
        lanes = []
        cols, valid = [], []
        for j in range(LANES):
            f = (j + 0.5) / LANES
            lt = np.interp(fine / 0.25, np.arange(n), x0 + (x1 - x0) * f)
            rr = np.minimum(r + np.round(fine / 0.25).astype(int), len(rows) - 1)
            t = T[rr, np.clip(np.round((lt - lats[0]) / 0.08).astype(int), 0, len(lats) - 1)]
            ok = t >= 0
            col = np.zeros((len(fine), 3), "f4")
            if ok.any():
                col[ok] = M.colour(t[ok], B.at(rows[r] + fine[ok], lt[ok]), 512)[:, :3]
                bare = col[np.maximum.accumulate(np.where(ok, np.arange(len(ok)), ok.argmax()))]
                g = flat[G["what"][np.minimum((rr // 2) * 2, len(G["what"]) - 1), np.clip(np.round((lt + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)]]
                vivid = np.ptp(g, axis=1) > 0.2  # colour in a gap is part of the pattern; bare road there is only a crack
                col = np.where((ok | ~vivid)[:, None], bare, g)
            for q in range(3):
                col[:, q] = median_filter(col[:, q], 7, mode="nearest")
            cols.append(col)
            valid.append(ok.any())
        ent = pal.many(4, np.concatenate(cols), 5, 0.58, 2.5).reshape(LANES, -1)
        # Where the lanes nearly agree, the blocks go straight across and the rest is wear.
        votes = np.stack([(ent == e).sum(0) for e in np.unique(ent)])
        most = np.unique(ent)[votes.argmax(0)]
        if (ent == most).mean() > 0.74:
            ent = np.repeat(most[None], LANES, 0)
        lined = []
        for j in range(LANES):
            e = ent[j].copy()
            # A block shorter than 25 cm is wear in the paint, not a block.
            cut = np.r_[0, np.nonzero(np.diff(e))[0] + 1, len(e)]
            for x, y in zip(cut, cut[1:]):
                if y - x < 6 and x:
                    e[x:y] = e[x - 1]
            cut = np.r_[0, np.nonzero(np.diff(e))[0] + 1]
            starts = [float(fine[c]) for c in cut]
            for i, c in enumerate(starts):  # an edge within 40 cm of one in the lane before is the same edge
                d = min(lined, key=lambda q: abs(q - c), default=99)
                if i and abs(d - c) < 0.6 and starts[i - 1] < d < (starts[i + 1] if i + 1 < len(starts) else 1e9):
                    starts[i] = d
            lined = starts[1:] or lined
            lanes.append([[round(c, 2) for c in starts], [int(e[c]) for c in cut]])
        out.append([round(float(rows[r]), 2), round((n - 1) * 0.25, 2), [round(q * 0.25, 2) for q in keep], [round(float(x0[q]), 2) for q in keep], [round(float(x1[q]), 2) for q in keep], np.round(prof[keep] * 1000).astype(int).tolist(), lanes])
    return out


# ---- everything that stands up
KINDS = ["rail", "tyre", "foam", "wall", "wire"]


def barrier_kind(name, rl):
    if rl == "wire" or re.search(r"(?<!conc)rete|recinto|fencing|debris", name, re.I):
        return 4
    if rl != "solid" or SEAT.search(name) or re.search(r"build|bridge|tunnel|tower|marquee|gantry|garage|pavil|yacht|hotel|roof", name, re.I):
        return -1
    if name.startswith("Section20"):
        return 2 if re.search("tyre", name, re.I) else 3
    if RAIL.search(name):
        return 0
    if TYRE.search(name):
        return 1
    if FOAM.search(name):
        return 2
    return 3 if WALL.search(name) or name.startswith("Section20") else -1


class Site:
    """Places near the lap turned into along, across and height above ground."""

    def __init__(self, B, G):
        self.B, self.G = B, G
        self.tree = cKDTree(np.c_[B.x, B.z, 3 * B.y])
        self.flat = cKDTree(np.c_[B.x, B.z])

    def road(self, x, y, z):
        B = self.B
        d, i = self.tree.query(np.c_[x, z, 3 * y], workers=2)
        dx, dz = x - B.x[i], z - B.z[i]
        return i + dx * B.nz[i] - dz * B.nx[i], dx * B.nx[i] + dz * B.nz[i], i

    def floor(self, s, lat):
        G = self.G
        r = np.round(s / ALONG).astype(int) % len(G["rows"])
        return G["Y"][r, np.clip(np.round((lat + SPAN) / ACROSS).astype(int), 0, len(G["lats"]) - 1)]


def sprinkle(M, ids, per):
    """Points spread evenly over triangles, about `per` to the square metre."""
    rng = np.random.default_rng(1)
    c = np.clip(np.ceil(M.area[ids] * per), 1, 600).astype(int)
    t = np.repeat(ids, c)
    u = rng.random((len(t), 2))
    u = np.where(u.sum(1, keepdims=True) > 1, 1 - u, u)
    on = lambda v: v[:, 0] + (v[:, 1] - v[:, 0]) * u[:, :1] + (v[:, 2] - v[:, 0]) * u[:, 1:]  # noqa: E731
    return t, on(M.v[t]), on(M.uv[t])


def upright(M, S, roles):
    """Samples on every steep surface near the lap: triangle, x, y, z, along, across, height above ground."""
    ok = np.isin(roles, ["solid", "wire"])[M.m] & (M.up < 0.55)
    g = M.v[:, :, [0, 2]].mean(1)
    k = np.nonzero(ok)[0]
    d, i = S.flat.query(g[k], distance_upper_bound=78, workers=2)
    k = k[np.isfinite(d) & (M.v[k, :, 1].min(1) < S.B.y[np.minimum(i, S.B.n - 1)] + 14)]
    t, p, uv = sprinkle(M, k, 9)
    s, lat, _ = S.road(*p.T)
    return t, p, s, lat, p[:, 1] - S.floor(s, np.clip(lat, -SPAN, SPAN)), uv


def barriers(M, B, U, roles, pal):
    """Rails, tyres, foam blocks, walls and fences, each followed along the road."""
    bk = np.array([barrier_kind(m["name"], r) for m, r in zip(M.mats, roles)])
    t, p, s, lat, h, uv = U
    # A cut-out picture that starts above a wall is the fence on top of it.
    for m in np.nonzero(bk == 3)[0]:
        if M.mats[m]["test"] and (M.m[t] == m).sum() > 40 and np.median(h[M.m[t] == m]) > 1.7 and M.picture(int(m), 128)[..., 3].mean() < 0.75:
            bk[m] = 4
    kd = bk[M.m[t]]
    wide_ = 0.25  # metres across in one cell here
    C = int(SPAN / wide_)
    out = []
    for kind in range(5):
        for side in (0, 1):
            g = 1 if side else -1
            k = (kd == kind) & (lat * g > 0.5) & (lat * g < SPAN - 0.3) & (h > -0.4) & (h < (9 if kind == 4 else 4.5))
            if not k.any():
                continue
            r, c = np.floor(s[k]).astype(int) % B.n, np.floor(lat[k] * g / wide_).astype(int)
            cell = r * C + c
            top, low = np.full(B.n * C, -9.0), np.full(B.n * C, 9.0)
            np.maximum.at(top, cell, h[k])
            np.minimum.at(low, cell, h[k])
            m = top > (1.2 if kind == 4 else 0.35)
            m &= (low < 0.75) if kind != 4 else (low < 4)
            m = m.reshape(B.n, C)
            if kind == 3:  # something this tall and this deep is a building
                m &= top.reshape(B.n, C) < 4.2
            wide = binary_dilation(binary_closing(np.pad(m, ((2, 2), (2, 2))), np.ones((3, 2)))[2:-2, 2:-2], np.ones((1, 3)))
            top, low = top.reshape(B.n, C), low.reshape(B.n, C)
            col = M.colour(t[k], None, 1024, uv[k])[:, :3]
            # Signs and lamps often stand on a wall: its own top is where the surface stops being continuous.
            bins = np.zeros((B.n * C, 22), "f4")
            np.add.at(bins, (cell, np.clip(np.floor((h[k] + 0.4) / 0.25).astype(int), 0, 21)), 1)
            bins = bins.reshape(B.n, C, 22)
            for ch in chains(wide, lambda w: (5 if kind in (0, 3) else 3) if w < 14 else 1e9):
                r0, a, b = ch
                n = len(a)
                a, b = a + 1, np.maximum(b - 1, a + 2)
                rr = r0 + np.arange(n)
                tp = np.array([top[q, int(x):int(y)].max(initial=-9) for q, x, y in zip(rr, a, b)])
                lw = np.array([low[q, int(x):int(y)].min(initial=9) for q, x, y in zip(rr, a, b)])
                ok = tp > -5
                if ok.sum() < 3:
                    continue
                tp = median_filter(np.interp(rr, rr[ok], tp[ok]), 5, mode="nearest")
                if kind != 4:
                    d = np.stack([bins[q, int(x):int(y)].sum(0) for q, x, y in zip(rr, a, b)])
                    d = gaussian_filter1d(d, 3, axis=0, mode="nearest")
                    thin = d < 0.3 * d[:, 1:4].max(1, keepdims=True)
                    thin[:, :3], thin[:, 21] = False, True
                    tp = np.minimum(tp, median_filter(thin.argmax(1) * 0.25 - 0.3, 5, mode="nearest"))
                    tp = median_filter(tp, min(15, n | 1), mode="nearest")
                lw = float(np.median(lw[ok]))
                even = lambda v: steady(median_filter(v, min(9, n | 1), mode="nearest"), 2.2 if n > 12 else 1.0) * wide_  # noqa: E731
                l0, l1 = even(a), even(b)
                l1 = np.maximum(l0 + 0.05, np.minimum(l1, l0 + (0.4 if kind == 0 else 1.2 if kind == 3 else 2.5)))
                keep = thin_out([l0, l1, tp], [0.1, 0.25, 0.12])
                # Its colour every metre, in a few flat tones.
                inside = np.nonzero((r >= r0) & (r < r0 + n))[0]
                q = r[inside] - r0
                inside = inside[(c[inside] >= a[q] - 1) & (c[inside] <= b[q])]
                q = r[inside] - r0
                cnt = np.bincount(q, minlength=n)
                cc = np.stack([np.bincount(q, col[inside, j], n) / np.maximum(cnt, 1) for j in range(3)], 1)
                if (cnt > 0).any():
                    i = np.maximum.accumulate(np.where(cnt > 0, np.arange(n), (cnt > 0).argmax()))
                    cc = median_filter(cc[i], (3, 1), mode="nearest")
                e = pal.many(6, cc, 8)
                cut = np.r_[0, np.nonzero(np.diff(e))[0] + 1]
                out.append([kind, side, int(r0), [int(i) for i in keep], np.round(l0[keep], 2).tolist(), np.round(l1[keep], 2).tolist(), np.round(tp[keep], 2).tolist(), round(max(0, lw), 2), [int(i) for i in cut], [int(e[i]) for i in cut]])
    return out


def outline(mask):
    """Rings of corner points round a shape of cells, outer edge first."""
    m = np.pad(mask, 1)
    nxt = {}
    for dr, dc, a, b in ((-1, 0, (0, 0), (0, 1)), (0, 1, (0, 1), (1, 1)), (1, 0, (1, 1), (1, 0)), (0, -1, (1, 0), (0, 0))):
        r, c = np.nonzero(m & ~np.roll(m, (-dr, -dc), (0, 1)))
        for y, x in zip(r.tolist(), c.tolist()):
            nxt.setdefault((y + a[0] - 1, x + a[1] - 1), []).append((y + b[0] - 1, x + b[1] - 1))
    rings = []
    while nxt:
        p0 = p = next(iter(nxt))
        ring = []
        while True:
            q = nxt[p].pop()
            if not nxt[p]:
                del nxt[p]
            ring.append(p)
            p = q
            if p == p0 or p not in nxt:
                break
        rings.append(np.array(ring, float))
    area = lambda q: 0.5 * np.sum(q[:, 1] * np.roll(q[:, 0], -1) - np.roll(q[:, 1], -1) * q[:, 0])  # noqa: E731
    return sorted(rings, key=lambda q: -abs(area(q)))


def tidy(ring, tol):
    """Fewer corners: a turned rectangle where one fits, else the ring simplified."""
    ring = (ring + np.roll(ring, -1, 0)) / 2  # middles of the cell edges lie closer to the true edge than the corners
    far = int(((ring - ring[0]) ** 2).sum(1).argmax())
    parts = []
    for q in (ring[:far + 1], np.vstack([ring[far:], ring[:1]])):
        a = [0, len(q) - 1]
        todo = [(0, len(q) - 1)]
        while todo:
            i, j = todo.pop()
            if j - i < 2:
                continue
            d = q[j] - q[i]
            le = np.hypot(*d) or 1
            e = np.abs((q[i + 1:j, 0] - q[i, 0]) * d[1] - (q[i + 1:j, 1] - q[i, 1]) * d[0]) / le
            k = int(e.argmax())
            if e[k] > tol:
                a.append(i + 1 + k)
                todo += [(i, i + 1 + k), (i + 1 + k, j)]
        parts.append(q[sorted(a)][:-1])
    s = np.vstack(parts)
    if len(s) < 3:
        return ring
    area = 0.5 * abs(np.sum(ring[:, 1] * np.roll(ring[:, 0], -1) - np.roll(ring[:, 1], -1) * ring[:, 0]))
    best = None
    for d in np.roll(s, -1, 0) - s:
        le = np.hypot(*d)
        if le < 1e-6:
            continue
        u = d / le
        w = np.array([-u[1], u[0]])
        x, y = ring @ u, ring @ w
        box = np.ptp(x) * np.ptp(y)
        if best is None or box < best[0]:
            best = (box, u, w, x.min(), x.max(), y.min(), y.max())
    if best and area > 0.8 * best[0]:
        _, u, w, x0, x1, y0, y1 = best
        k = (1 - np.sqrt(area / best[0])) / 2  # shrink so the area stays right
        dx, dy = (x1 - x0) * k, (y1 - y0) * k
        return np.array([u * x + w * y for x, y in ((x0 + dx, y0 + dy), (x1 - dx, y0 + dy), (x1 - dx, y1 - dy), (x0 + dx, y1 - dy))])
    return s


def blocks(M, B, S, U, kinds, roles, pal, floor_at):
    """Buildings, stands, roofs, bridges and vehicles as flat or sloping slabs over a measured outline."""
    q = 0.5
    lo = np.array([B.x.min(), B.z.min()]) - 80
    shape = ((np.array([B.x.max(), B.z.max()]) + 80 - lo) / q).astype(int) + 1
    c = np.floor((np.c_[B.x, B.z] - lo) / q).astype(int)
    line = np.ones(shape, bool)
    line[c[:, 0], c[:, 1]] = False
    near = distance_transform_edt(line) * q < 72
    ci = np.stack(np.nonzero(near), 1)
    P = lo + (ci + 0.5) * q
    bk = np.array([barrier_kind(m["name"], r) for m, r in zip(M.mats, roles)])
    good = (roles == "solid") & ~np.isin(kinds, [TURF, PIT, SEA, 4, 5]) & ~np.isin(bk, [0, 1, 2, 4])
    ids = np.nonzero(good[M.m] & (M.up > 0.12))[0]
    fl = floor_at(P)
    p, t, y = cast(P, M.v[ids])
    t = ids[t]
    k = y > fl[p] + 0.75
    p, t, y = solid_hits(M, p[k], t[k], y[k], P)
    Y, T = layers(len(P), p, t, y, 8)
    # Where something solid stands between knee and head height.
    ut, up, us, ul, uh, uuv = U
    k = (uh > 0.5) & (uh < 2.3) & (roles[M.m[ut]] == "solid")
    w = np.floor((up[k][:, [0, 2]] - lo) / q).astype(int)
    w = w[(w >= 0).all(1) & (w < shape).all(1)]
    legs = np.zeros(shape, bool)
    legs[w[:, 0], w[:, 1]] = True
    legs = binary_dilation(legs, np.ones((3, 3)))
    # Mean side colour of whatever stands in each two metre square.
    k = (roles[M.m[ut]] == "solid") & (uh > 0.8)
    big = (np.array(shape) // 4 + 2)
    w = np.clip(np.floor((up[k][:, [0, 2]] - lo) / (4 * q)).astype(int), 0, big - 1)
    w = w[:, 0] * big[1] + w[:, 1]
    sc = M.colour(ut[k], None, 256, uuv[k])[:, :3]
    cnt = np.bincount(w, minlength=big[0] * big[1])
    side = np.stack([np.bincount(w, sc[:, j], big[0] * big[1]) for j in range(3)], 1)
    names = [m["name"] for m in M.mats]
    seat = np.array([bool(SEAT.search(n)) for n in names])
    car = np.array([bool(re.search(r"truck|\bcar_|cars|veh|van|tractor|sprinter|ambulance|pickup|fork|flatbed|crane|lorry|bus_|sedan|jcb|cherry|tow", n, re.I)) for n in names])
    house = np.array([bool(re.search(r"build|hotel|window|fach|pit_?b|garage|paddock|pavil|tower|glass|office|warehouse|house", n, re.I)) for n in names])
    at = np.full(shape, -1, "i4")
    # Seats somewhere under the top surface: whatever covers them is a roof.
    seated = (np.where(T[:, 1:] >= 0, seat[M.m[np.maximum(T[:, 1:], 0)]], False) & (Y[:, 1:] < Y[:, :1] - 2)).any(1)
    out = []
    for layer in range(2):
        if layer == 0:
            h, tr = Y[:, 0].copy(), T[:, 0].copy()
        else:
            # Under roofs: the next surface at least two metres down.
            below = np.where((Y < (Y[:, :1] - 2.0)) & (T >= 0), Y, -np.inf)
            j = below.argmax(1)
            r = np.arange(len(P))
            h, tr = below[r, j], np.where(np.isfinite(below[r, j]), T[r, j], -1)
            h[~floating] = -np.inf  # noqa: F821
        # Seats standing on bare steps make those steps a stand.
        with np.errstate(invalid="ignore"):
            sat = (np.where(T >= 0, seat[M.m[np.maximum(T, 0)]], False) & (np.abs(Y - h[:, None]) < 1.3)).any(1)
        # Rows of seats have gaps and steps between them: close those, so a stand is one slope.
        own = np.isfinite(h) & (tr >= 0) & seat[M.m[np.maximum(tr, 0)]]
        if own.any():
            g = np.full(shape, -1e3, "f4")
            g[ci[own, 0], ci[own, 1]] = h[own]
            c5 = grey_closing(g, size=(5, 5))[ci[:, 0], ci[:, 1]]
            fill = (c5 > -900) & (~np.isfinite(h) | own | (h < c5))
            if own.sum() < len(own):
                near_ = distance_transform_edt(g < -900, return_distances=False, return_indices=True)
                src = np.full(shape, -1, "i4")
                src[ci[:, 0], ci[:, 1]] = tr
                tr[fill] = src[near_[0], near_[1]][ci[fill, 0], ci[fill, 1]]
            h[fill] = c5[fill]
        have = np.isfinite(h)
        idx = np.nonzero(have)[0]
        if not len(idx):
            break
        at[:] = -1
        at[ci[idx, 0], ci[idx, 1]] = np.arange(len(idx))
        hh = h[idx]
        A, C = [], []
        for d in ((1, 0), (0, 1)):
            n = np.minimum(ci[idx] + d, shape - 1)
            j = at[n[:, 0], n[:, 1]]
            ok = (j >= 0) & (np.abs(hh - hh[np.maximum(j, 0)]) < 0.7)
            A.append(np.nonzero(ok)[0])
            C.append(j[ok])
        A, C = np.concatenate(A), np.concatenate(C)
        _, lab = connected_components(coo_matrix((np.ones(len(A), bool), (A, C)), (len(idx), len(idx))), directed=False)
        count = np.bincount(lab)
        order = np.argsort(lab, kind="stable")
        ends = np.cumsum(count)
        floating = np.zeros(len(P), bool)
        for i in np.nonzero(count >= 9)[0]:
            k = order[ends[i] - count[i]:ends[i]]
            cells, z = ci[idx[k]], hh[k]
            pt = P[idx[k]]
            tri = tr[idx[k]]
            mt = M.m[tri]
            a, b = cells.min(0), cells.max(0)
            mask = np.zeros(b - a + 1, bool)
            mask[tuple((cells - a).T)] = True
            mask = binary_fill_holes(mask) if mask.sum() < 60 else binary_closing(np.pad(mask, 2), np.ones((3, 3)))[2:-2, 2:-2] | mask
            size = count[i] * q * q
            thin = 2 * size / max(1, (np.diff(np.pad(mask, 1).astype(int), axis=0) != 0).sum() * q * 0.8 + (np.diff(np.pad(mask, 1).astype(int), axis=1) != 0).sum() * q * 0.8)
            up_ = float(np.median(z - fl[idx[k]]))
            wall = np.isin(bk[mt], [3]).mean() > 0.5
            if thin < 0.34 or (wall and up_ < 2.2) or (up_ < 1.0 and size < 4):
                continue
            edge = mask & ~binary_erosion(mask)
            e = np.stack(np.nonzero(edge), 1) + a
            stands = legs[e[:, 0], e[:, 1]].mean() > 0.22 or up_ < 2.4
            if layer == 0 and seated[idx[k]].mean() > 0.25:
                stands = False
            floating[idx[k]] = not stands
            mean = pt.mean(0)
            coef, *_ = np.linalg.lstsq(np.c_[pt - mean, np.ones(len(pt))], z, rcond=None)
            fit = np.c_[pt - mean, np.ones(len(pt))] @ coef
            if np.abs(z - fit).mean() > 0.5 or np.hypot(*coef[:2]) > 1.2 or len(k) < 20:
                coef = np.array([0, 0, np.median(z)])
            col = np.median(M.colour(tri[:: max(1, len(tri) // 200)], pt[:: max(1, len(tri) // 200)], 32)[:, :3], 0)
            w = np.clip(np.floor((pt[:: max(1, len(pt) // 300)] - lo) / (4 * q)).astype(int), 0, big - 1)
            w = np.unique(w[:, 0] * big[1] + w[:, 1])
            sidecol = side[w].sum(0) / max(1, cnt[w].sum()) if cnt[w].sum() else col * 0.8
            kind = 1 if (seat[mt].mean() > 0.5 or sat[idx[k]].mean() > 0.22) and up_ > 0.8 and (stands or layer) else 2 if car[mt].mean() > 0.4 else 3 if up_ > 4.5 and stands and (house[mt].mean() > 0.3 or size > 60) else 0
            s_, lat, _ = S.road(pt[::7, 0], np.full(len(pt[::7]), 0) + S.B.y[S.flat.query(pt[::7])[1]], pt[::7, 1])
            over = (np.abs(lat) < 5) & (z[::7] > S.B.y[S.flat.query(pt[::7])[1]] + 3)
            length = float(np.ptp(s_[over])) if over.any() else 0.0
            if length > B.n / 2:
                length = 20.0
            if length:
                stands = False  # it spans the road, so it cannot reach the ground there
            rings = [np.round(tidy(r, 0.8) * q, 2) for r in outline(mask)[:6]]
            bent = np.abs(z - fit).mean() > 0.3
            rings = [r for j, r in enumerate(rings) if len(r) >= 3 and (not j or 0.5 * abs(np.sum(r[:, 1] * np.roll(r[:, 0], -1) - np.roll(r[:, 1], -1) * r[:, 0])) > 12)]
            if not rings:
                continue
            off = lo + a * q
            base = float(np.median(fl[idx[k]])) if stands else float(np.median(z)) - (1.4 if length else 0.45)
            tall = 0
            if bent and size > 40:  # a curved roof: its own height at every corner
                near_ = cKDTree(pt)
                tall = [np.round(z[near_.query(r + off, k=min(5, len(pt)))[1]].mean(1), 2).tolist() for r in rings]
            out.append([kind, int(stands), round(length), pal.add(7, col), pal.add(7, sidecol), round(base, 2), [round(float(v), 4) for v in coef[:2]], [round(float(v), 2) for v in (*mean, coef[2])], [np.round(r + off, 2).ravel().tolist() for r in rings], tall])
    return out


def gantries(M, B, roles, slabs, pal):
    """Bridges and sign gantries too open or too thin to show up as slabs: a beam across the road on two legs."""
    ids = np.nonzero((roles == "solid")[M.m])[0]
    g = M.v[ids][:, :, [0, 2]].mean(1)
    d, i = cKDTree(np.c_[B.x, B.z]).query(g, distance_upper_bound=40, workers=2)
    ok = np.isfinite(d)
    y = M.v[ids][:, :, 1]
    j = np.minimum(i, B.n - 1)
    ids = ids[ok & (y.max(1) > B.y[j] + 3.5) & (y.min(1) < B.y[j] + 14)]
    if not len(ids):
        return [], []
    t, p, uv = sprinkle(M, ids, 6)
    _, i = cKDTree(np.c_[B.x, B.z]).query(p[:, [0, 2]], workers=2)
    dx, dz = p[:, 0] - B.x[i], p[:, 2] - B.z[i]
    s, lat, h = i + dx * B.nz[i] - dz * B.nx[i], dx * B.nx[i] + dz * B.nz[i], p[:, 1] - B.y[i]
    ok = (h > 3.6) & (h < 13)
    s, lat, h, t, uv = s[ok], lat[ok], h[ok], t[ok], uv[ok]
    r = np.floor(s).astype(int) % B.n
    wide = np.zeros((B.n, 12), bool)  # which metres across the road have something above them
    mid = np.abs(lat) < 6
    wide[r[mid], np.floor(lat[mid] + 6).astype(int)] = True
    full = gaussian_filter1d(wide.astype(float), 0.8, axis=0, mode="wrap") > 0.12
    lab, n = label(binary_closing(np.pad(full.mean(1) > 0.8, 3), np.ones(3))[3:-3])
    beams, legs = [], []
    for q in range(1, n + 1):
        w = np.nonzero(lab == q)[0]
        a, b = float(w[0]), float(w[-1] + 1)
        c = (a + b) / 2
        x0, z0 = B.at(c, 0)
        over = [k for k in slabs if k[2] > 0 and np.hypot(k[7][0] - x0, k[7][1] - z0) < 25]
        reach = [np.reshape(k[8][0], (-1, 2)) @ [B.nx[int(c) % B.n], B.nz[int(c) % B.n]] for k in over]
        if b - a > 14 or any(np.ptp(v) > 9 for v in reach):
            continue
        slabs[:] = [k for k in slabs if not any(k is o for o in over)]  # only scraps of it were found before
        k = (r >= a) & (r < b)
        cols = np.bincount(np.clip(np.floor(lat[k] + 40).astype(int), 0, 79), minlength=80) > 0
        lo = hi = 40
        while lo > 8 and cols[lo - 2:lo].any():
            lo -= 1
        while hi < 72 and cols[hi:hi + 2].any():
            hi += 1
        l0, l1 = lo - 40.0, hi - 40.0
        k &= np.abs(lat) < 7
        low, top = np.percentile(h[k], [4, 96])
        s0, s1 = np.percentile(s[k] % B.n, [4, 96]) if b < B.n - 2 else (a, b)
        s1 = max(s1, s0 + 0.5)
        col = np.maximum(np.median(M.colour(t[k], None, 128, uv[k])[:, :3], 0), 0.2)
        ring = np.r_[[B.at(u, v) for u, v in ((s0, l0), (s1, l0), (s1, l1), (s0, l1))]]
        y = float(B.height(c))
        beams.append([0, 0, 1, pal.add(7, col), pal.add(7, col), round(y + float(low), 2), [0, 0], [round(float(x0), 2), round(float(z0), 2), round(y + float(top), 2)], [np.round(ring, 2).ravel().tolist()], 0])
        for u, v in ((s0, l0), (s1, l0), (s1, l1), (s0, l1)):
            x, z = B.at(u, v)
            legs.append([round(float(x), 2), round(float(z), 2), round(y, 2), round(float(low) + 0.3, 1)])
    return beams, legs


def foliage(M, roles):
    """The usual colour of this circuit's trees."""
    out, w = np.zeros(3), 0
    for m in np.nonzero(roles == "tree")[0]:
        a = float(M.area[M.m == m].sum())
        pic = M.picture(int(m), 64)
        leaf = pic[pic[..., 3] > 0.5][:, :3]
        if a and len(leaf):
            out, w = out + leaf.mean(0) * M.gain(int(m)) * a, w + a
    return np.round(np.clip(out / max(w, 1e-9), 0, 1) * 255).astype(int).tolist() if w else [76, 88, 48]


def posts(M, S, U, roles, kinds):
    """Light masts and other tall thin things: x, z, foot, height."""
    pole = np.array([bool(re.search(r"light|pole|lamp|mast|pylon|luci|focos|speaker|tannoy", m["name"], re.I)) and r == "solid" for m, r in zip(M.mats, roles)])
    t, p, s, lat, h, uv = U
    k = pole[M.m[t]] & (h > 0.3) & (np.abs(lat) > 4)
    q = 0.6
    lo = p[:, [0, 2]].min(0) - 1
    c = np.floor((p[k][:, [0, 2]] - lo) / q).astype(int)
    m = np.zeros(c.max(0, initial=0) + 3, bool)
    m[c[:, 0], c[:, 1]] = True
    lab, n = label(m, np.ones((3, 3)))
    i = lab[c[:, 0], c[:, 1]]
    out = []
    order = np.argsort(i, kind="stable")
    ends = np.searchsorted(i[order], np.arange(1, n + 2))
    for a, b in zip(ends, ends[1:]):
        j = order[a:b]
        if len(j) < 3:
            continue
        g, hh = p[k][j], h[k][j]
        if hh.max() < 3 or hh.min() > 2.5 or max(np.ptp(g[:, 0]), np.ptp(g[:, 2])) > 4.5:
            continue
        foot = g[hh < hh.min() + 1.5]
        out.append([round(float(foot[:, 0].mean()), 2), round(float(foot[:, 2].mean()), 2), round(float(g[:, 1].max() - hh.max()), 2), round(float(hh.max()), 1)])
    # Others are only known by their shape: very thin, and taller than any fence.
    seen = [q[:2] for q in out]
    for m in np.unique(M.m[t]):
        if pole[m] or roles[m] != "solid" or SEAT.search(M.mats[m]["name"]):
            continue
        k = (M.m[t] == m) & (h > 0.3) & (np.abs(lat) > 5)
        if k.sum() < 5:
            continue
        g, hh = p[k], h[k]
        c = np.floor((g[:, [0, 2]] - lo) / q).astype(int)
        c -= c.min(0) - 1
        w = np.zeros(c.max(0) + 2, bool)
        w[c[:, 0], c[:, 1]] = True
        lab, n = label(w, np.ones((3, 3)))
        i = lab[c[:, 0], c[:, 1]]
        order = np.argsort(i, kind="stable")
        ends = np.searchsorted(i[order], np.arange(1, n + 2))
        for a, b in zip(ends, ends[1:]):
            j = order[a:b]
            if len(j) < 5 or hh[j].max() < 5 or hh[j].min() > 1.5 or max(np.ptp(g[j, 0]), np.ptp(g[j, 2])) > 4:
                continue
            f = j[(hh[j] > 0.5) & (hh[j] < 4)]
            if len(f) < 2 or max(np.ptp(g[f, 0]), np.ptp(g[f, 2])) > 0.7:
                continue
            x, z = float(g[f, 0].mean()), float(g[f, 2].mean())
            if seen and min((x - u) ** 2 + (z - v) ** 2 for u, v in seen) < 1.5:
                continue
            seen.append((x, z))
            out.append([round(x, 2), round(z, 2), round(float(np.median(g[j, 1] - hh[j])), 2), round(float(hh[j].max()), 1)])
    return out


def trees(M, B, S, roles, floor_at):
    """Every tree: x, z, foot, height, width."""
    leaf = np.array([r == "tree" for r in roles])
    rows = []
    for m in np.nonzero(leaf)[0]:
        i = np.nonzero(M.m == m)[0]
        if not len(i):
            continue
        v = M.v[i].reshape(-1, 3)
        _, w = np.unique(np.round(v * 100).astype(np.int64) @ np.array([1, 4000037, 16000057]), return_inverse=True)
        w = w.reshape(-1, 3)
        _, lab = connected_components(coo_matrix((np.ones(len(w) * 2, bool), (np.r_[w[:, 0], w[:, 1]], np.r_[w[:, 1], w[:, 2]])), (w.max() + 1,) * 2), directed=False)
        o = lab[w.ravel()]
        n = o.max() + 1
        lo, hi = np.full((n, 3), np.inf), np.full((n, 3), -np.inf)
        np.minimum.at(lo, o, v)
        np.maximum.at(hi, o, v)
        ok = np.isfinite(lo[:, 0])
        # Rows and clumps of trees made as one piece: one tree for every few metres that has leaves.
        far = np.maximum(hi[:, 0] - lo[:, 0], hi[:, 2] - lo[:, 2])
        big = ok & (far > 12) & (far > 1.15 * (hi[:, 1] - lo[:, 1]))
        if big.any():
            _, pt, _ = sprinkle(M, i[big[o[::3]]], 0.6)
            c = np.floor(pt[:, [0, 2]] / 6.5).astype(int)
            _, inv, cnt = np.unique(c, axis=0, return_inverse=True, return_counts=True)
            inv = inv.ravel()
            a, b = np.full((len(cnt), 3), np.inf), np.full((len(cnt), 3), -np.inf)
            np.minimum.at(a, inv, pt)
            np.maximum.at(b, inv, pt)
            c = np.stack([np.bincount(inv, pt[:, j]) / cnt for j in (0, 2)], 1)
            k = (cnt > 3) & (b[:, 1] - a[:, 1] > 1.5)
            wide = np.minimum(3.4, (b[:, 1] - a[:, 1]) * 0.35)
            rows.append(np.c_[c[:, 0] - wide, a[:, 1], c[:, 1] - wide, c[:, 0] + wide, b[:, 1], c[:, 1] + wide][k])
            ok &= ~big
        rows.append(np.c_[lo[ok], hi[ok]])
    if not rows:
        return []
    b = np.concatenate(rows)
    h, w = b[:, 4] - b[:, 1], np.hypot(b[:, 3] - b[:, 0], b[:, 5] - b[:, 2]) / 1.3
    out = []
    # Loose leaves and twigs belong to whatever tree they hang on: gather them in four metre squares.
    small = (h < 2.2) & (w < 5)
    if small.any():
        q = b[small]
        c = np.floor(np.c_[(q[:, 0] + q[:, 3]) / 2, (q[:, 2] + q[:, 5]) / 2] / 4.5).astype(int)
        _, inv, cnt = np.unique(c, axis=0, return_inverse=True, return_counts=True)
        inv = inv.ravel()
        lo, hi = np.full((len(cnt), 3), np.inf), np.full((len(cnt), 3), -np.inf)
        np.minimum.at(lo, inv, q[:, :3])
        np.maximum.at(hi, inv, q[:, 3:])
        g = np.c_[lo, hi]
        b = np.concatenate([b[~small], g[(hi[:, 1] - lo[:, 1] > 1.2) | (cnt > 3)]])
        h, w = b[:, 4] - b[:, 1], np.hypot(b[:, 3] - b[:, 0], b[:, 5] - b[:, 2]) / 1.3
    for (x0, y0, z0, x1, y1, z1), hh, ww in zip(b, h, w):
        n = 1 if ww < 2.1 * hh + 1 else min(40, int(round(ww / max(2.5, hh * 0.85))))
        for j in range(n):
            f = (j + 0.5) / n
            out.append((x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, y0, hh, min(ww / n * 1.05, hh * 1.5 + 1)))
    a = np.array(out)
    a = a[(a[:, 3] > 0.9) & (a[:, 3] < 45)]
    if not len(a):
        return []
    d, _ = S.flat.query(a[:, :2])
    a = a[(d < NEAR) & (d > 4 + 0.25 * a[:, 4])]
    # Crossed pictures of one tree share its middle: keep the tallest.
    a = a[np.argsort(-a[:, 3])]
    tree, gone = cKDTree(a[:, :2]), np.zeros(len(a), bool)
    for i, near in enumerate(tree.query_ball_point(a[:, :2], np.clip(a[:, 3] * 0.16, 0.6, 1.8))):
        if not gone[i]:
            for j in near:
                if j > i:
                    gone[j] = True
    a = a[~gone]
    a[:, 2] = np.minimum(a[:, 2], floor_at(a[:, :2]) + 0.5) if len(a) else a[:, 2]
    return a


class Land:
    """The country round the lap on a two metre grid, used outside the unrolled ground."""

    def __init__(self, M, B, G, S, lim, kinds, roles, pal):
        self.q = q = 2.0
        self.lo = lo = np.floor(np.array([B.x.min(), B.z.min()]) - 130)
        self.shape = sh = (np.ceil((np.array([B.x.max(), B.z.max()]) + 130 - lo) / (4 * q)).astype(int) * 4 + 1)
        g = np.stack(np.meshgrid(np.arange(sh[0]), np.arange(sh[1]), indexing="ij"), -1).reshape(-1, 2)
        P = lo + g * q
        d, i = S.flat.query(P, workers=2)
        k = np.nonzero(d < 125)[0]
        ids = np.nonzero(((roles == "solid") & np.isin(kinds, [HARD, TURF, PIT, SEA]))[M.m] & (M.up > 0.3))[0]
        p, t, y = cast(P[k], M.v[ids], 4.0)
        p, t, y = solid_hits(M, p, ids[t], y, P[k])
        ref = B.y[i[k]]
        soft = np.isin(kinds[M.m[t]], [TURF, PIT, SEA])
        # Prefer open ground, near the height of the road beside it.
        score = np.abs(y - ref[p]) + np.where(soft, 0, 6) + np.where(y > ref[p] + 1 + d[k][p] * 0.5, 30, 0)
        # Two layers a few centimetres apart: the upper one is what shows.
        o = np.lexsort((score, p))
        if len(o):
            top = np.full(len(k), np.nan)
            f = o[np.r_[True, np.diff(p[o]) > 0]]
            top[p[f]] = y[f]
            score = np.where((y >= top[p]) & (y < top[p] + 0.15), -y - 1000, score)
            o = np.lexsort((score, p))
        first = o[np.r_[True, np.diff(p[o]) > 0]] if len(o) else o
        H, W = np.full(len(P), np.nan), np.full(len(P), -1)
        H[k[p[first]]] = y[first]
        mt = M.m[t[first]]
        for m in np.unique(mt):
            a = first[mt == m]
            if "Multilayer" in M.mats[m]["shader"] and "Mask" in M.mats[m]["tex"]:
                W[k[p[a]]] = pal.many(int(kinds[m]), M.colour(t[a], P[k[p[a]]], 32)[:, :3], 3, 0.5)
            else:
                W[k[p[a]]] = pal.add(int(kinds[m]), M.picture(int(m), 32)[..., :3].mean((0, 1)) * M.bright(int(m)))
        H, W = H.reshape(sh), W.reshape(sh)
        bad = np.isnan(H)
        H, W = nearest_fill(H, bad), nearest_fill(W, W < 0)
        self.d = d.reshape(sh)
        s, lat, j = S.road(P[:, 0], H.ravel(), P[:, 1])
        side = (lat > 0).astype(int)
        reach = np.minimum(lim[side, j], lim[side, (j + 2) % B.n])
        inside = (np.abs(lat) < reach - 1.0) & (np.hypot(P[:, 0] - B.x[j], P[:, 1] - B.z[j]) < np.abs(lat) + 1.5)
        rim = (np.abs(lat) < SPAN + 3) & ~inside
        f = S.floor(s, np.clip(lat, -SPAN, SPAN))
        H = H.ravel()
        close = np.abs(lat) <= SPAN + 0.5
        H[close] = f[close]
        self.H, self.W, self.inside = H.reshape(sh), W, (inside & close).reshape(sh)
        smooth = gaussian_filter(self.H, 1.2)
        self.H = np.where((self.d > SPAN + 6), smooth, self.H)

    def __call__(self, P):
        g = (P - self.lo) / self.q
        i = np.clip(np.floor(g).astype(int), 0, np.array(self.shape) - 2)
        f = np.clip(g - i, 0, 1)
        H = self.H
        return (H[i[:, 0], i[:, 1]] * (1 - f[:, 0]) + H[i[:, 0] + 1, i[:, 1]] * f[:, 0]) * (1 - f[:, 1]) + (H[i[:, 0], i[:, 1] + 1] * (1 - f[:, 0]) + H[i[:, 0] + 1, i[:, 1] + 1] * f[:, 0]) * f[:, 1]


def pack(path, head, arrays):
    """One compressed file: length of the header, the header as JSON, then each array as plain bytes."""
    head["arrays"], o = {}, 0
    for k, a in arrays.items():
        head["arrays"][k] = [str(a.dtype), list(a.shape), o]
        o += a.nbytes + (-a.nbytes) % 4
    h = json.dumps(head, separators=(",", ":")).encode()
    h += b" " * (-len(h) % 4)
    body = b"".join(a.tobytes() + bytes((-a.nbytes) % 4) for a in arrays.values())
    data = gzip.compress(struct.pack("<I", len(h)) + h + body, 9, mtime=0)
    path.write_bytes(data)
    return len(data)


def measure(cid):
    t0 = time.time()
    M = Model(cid)
    t = M.t
    B, pal = Base(M.line, np.array(t["slope"])), Palette()
    names = [m["name"] for m in M.mats]
    kinds, roles = np.array([surface(n) for n in names]), np.array([role(m) for m in M.mats])
    # Road markings that share a name with dirt and skid marks are still markings.
    for m in np.nonzero((roles == "decal") & (kinds == 5))[0]:
        if M.mats[m]["test"] and not re.search(r"groove|skid|marble|rubber|dirt|shadow|stain|sporco|wet|glass", names[m], re.I):
            roles[m] = "solid"
    # Cut-out pictures lying flat on the tarmac are markings, whatever they are called.
    for m, mt in enumerate(M.mats):
        k = M.m == m
        if mt["test"] and kinds[m] == HARD and roles[m] == "solid" and re.search(r"decals?$|marks$|spots$|paint", mt["name"], re.I) and k.any() and M.area[k & (M.up > 0.9)].sum() > 0.97 * M.area[k].sum() and M.picture(m, 64)[..., 3].mean() < 0.8:
            kinds[m] = 5
    # Pieces of sign material lying flat beside the road are painted kerbs.
    mid = M.v.mean(1)
    d, i = cKDTree(np.c_[B.x, B.z]).query(mid[:, [0, 2]], workers=2)
    low = (M.up > 0.95) & (d > 2) & (d < 14) & (np.abs(mid[:, 1] - B.y[i]) < 0.3)
    for m in range(len(names)):
        k = np.nonzero(low & (M.m == m))[0] if re.search(r"^signs? \d", names[m]) and roles[m] == "solid" else []
        if len(k) and M.area[k].sum() > 30 and np.ptp(M.colour(k, None)[:, :3], axis=1).max() > 0.15:
            strip = np.bincount(i[k] // 5, M.area[k])
            wide = np.median(strip[strip > 0.5]) / 5 if (strip > 0.5).any() else 1
            slim = wide < 3.2  # wider ones are painted run-off
            line_ = wide < 0.5  # and thin ones are lines or grid boxes
            if line_:
                k = np.nonzero((M.up > 0.95) & (M.m == m) & (d < 14) & (np.abs(mid[:, 1] - B.y[i]) < 0.3))[0]
            if not slim:
                k = np.nonzero((M.up > 0.95) & (M.m == m) & (d < 50) & (np.abs(mid[:, 1] - B.y[i]) < 0.3 + 0.05 * d))[0]
            M.m[k] = len(M.mats)
            M.mats.append(dict(M.mats[m], name="flat line" if line_ else "flat kerb" if slim else "flat panel"))
            kinds, roles, names = np.r_[kinds, 5 if line_ else 4 if slim else HARD], np.r_[roles, ["solid"]], names + [M.mats[-1]["name"]]
    # Whatever the lap itself runs on is road.
    ids = np.nonzero((roles == "solid")[M.m] & (M.up > 0.6))[0]
    s = np.arange(0, B.n, 2.0)
    p, hit, y = cast(B.at(s, 0), M.v[ids])
    low = np.abs(y - B.height(s[p])) < 0.4
    under = np.bincount(M.m[ids[hit[low]]], minlength=len(names)) / len(s)
    for m in np.nonzero((under > 0.04) & (kinds == 9))[0]:
        print(f"   {names[m]} is under {under[m]:.0%} of the lap: road")
        kinds[m] = HARD
    G = ground(M, B, kinds, roles, pal)
    lim = limits(B, G)
    S = Site(B, G)
    land = Land(M, B, G, S, lim, kinds, roles, pal)
    print(f"   {len(pal.rows)} ground colours")
    pal.most = 4000  # everything stored as one byte is done
    lines, striped = paint(M, B, G, kinds, roles, pal, cid)
    kerb = kerbs(M, B, G, kinds, roles, pal, striped)
    U = upright(M, S, roles)
    walls = barriers(M, B, U, roles, pal)
    slabs = blocks(M, B, S, U, kinds, roles, pal, land)
    masts = posts(M, S, U, roles, kinds)
    beams, legs = gantries(M, B, roles, slabs, pal)
    slabs, masts = slabs + beams, masts + legs
    wood = trees(M, B, S, roles, land)
    r = slice(None, None, int(2 / ALONG))
    lats = np.arange(-SPAN, SPAN + 1e-6, 1.0)
    Y = G["Y"][r][:, :: int(1 / ACROSS)] - B.height(G["rows"][r])[:, None]
    Y = np.clip(np.round(gaussian_filter1d(Y, 0.6, axis=0, mode="wrap") * 200), -32000, 32000).astype("<i2")
    LH = land.H[::2, ::2]
    y0 = float(np.floor(LH.min()))
    LH = np.round((LH - y0) * 100).astype("<i2")
    r3 = lambda a, k=3: [round(float(v), k) for v in a]  # noqa: E731
    lap = lap_on(cid, t["x"], t["z"], t["step"], t["gate"])
    head = dict(step=B.step, x=r3(B.x), y=r3(B.y), z=r3(B.z), reach=[r3(a, 2) for a in lim], ribbon=dict(span=SPAN, across=ACROSS, along=ALONG / 2),
                line=dict(step=t["step"], x=t["x"], y=t["y"], z=t["z"], slope=t["slope"], gate=t["gate"], start=lap[1] if lap else t["gate"], s=lap[0] if lap else None),
                land=dict(x=float(land.lo[0]), z=float(land.lo[1]), q=land.q, y=y0), palette=pal.rows, leaf=foliage(M, roles), paint=lines, kerbs=kerb, walls=walls, slabs=slabs, posts=masts)
    diff = lambda a: np.diff(a, axis=0, prepend=np.zeros((1, a.shape[1]), a.dtype)).astype(a.dtype)  # noqa: E731
    wd = np.zeros((0, 5), "<f4") if not len(wood) else np.asarray(wood)
    wd = np.round(wd * [4, 4, 10, 10, 10]).astype("<i2")
    size = pack(PUBLIC / f"survey/{cid}.bin", head, dict(what=G["what"].astype("u1"), rise=diff(Y), land=diff(LH), cover=land.W.astype("u1"), inside=land.inside[::2, ::2].astype("u1"), trees=wd))
    total = [sum(b[3][-1] for b in walls if b[0] == k) for k in range(5)]
    print(f"{cid}: {B.n} m, kerbs {len(kerb)} ({sum(k[1] for k in kerb):.0f} m), paint {len(lines)}, " + ", ".join(f"{n} {v} m" for n, v in zip(KINDS, total)) + f", slabs {len(slabs)}, gantries {len(beams)}, posts {len(masts)}, trees {len(wood)}, colours {len(pal.rows)}, {size / 1e6:.2f} MB, {time.time() - t0:.0f} s", flush=True)


def listing(cid):
    M = Model(cid)
    B = Base(M.line, np.array(M.t["slope"]))
    roles = np.array([role(m) for m in M.mats])
    use = np.isin(roles, ["solid"])[M.m] & (M.up > 0.3)
    lats = np.arange(-30, 30.01, 0.5)
    H, W = march(M, B, np.arange(0, B.n, 3.0), lats, use)
    ok = W >= 0
    m = np.where(ok, M.m[np.maximum(W, 0)], -1)
    print(f"## {cid} {B.n} m, {len(M.v) / 1e6:.2f} M triangles near, nothing under {1 - ok.mean():.1%}")
    for k in np.argsort(-np.bincount(m[ok], minlength=len(M.mats)))[:26]:
        a = (m == k)
        if a.sum() < 40:
            break
        q = M.picture(int(k), 16)
        c = (q[..., :3].mean((0, 1)) * M.bright(int(k)) * 255).astype(int)
        print(f"  {M.mats[k]['name']:<30} {M.mats[k]['shader'][2:12]:<11}{M.mats[k]['blend']}{M.mats[k]['test']} {a.mean():6.1%} at {np.abs(lats)[None].repeat(len(a), 0)[a].mean():4.1f} m  {tuple(c.tolist())} alpha {q[..., 3].mean():.2f}")


if __name__ == "__main__":
    which = sorted(p.name for p in LOCAL.iterdir()) if sys.argv[1] == "all" else sys.argv[1].split(",")
    for c in which:
        listing(c) if sys.argv[2:] == ["list"] else measure(c)
