"""Turn a full-size circuit model you own into a fast local copy for "Fly a lap".

    python backend/scripts/bring_track.py monza E:/mods-unpacked      one circuit
    python backend/scripts/bring_track.py all E:/mods-unpacked        every circuit in LAYOUT that is there

Writes frontend/public/local/tracks/<id>/, which git ignores. These copies are for this computer only:
the models, textures and logos belong to their makers, so do not publish them. Without them the site
uses its own drawn version of each track.
"""
import hashlib
import io
import json
import re
import struct
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).parent))
from kn5_read import load  # noqa: E402

PUBLIC = Path(__file__).parents[2] / "frontend/public"
OUT = PUBLIC / "local"
# id: (track folder name, list of model files, folder with the racing line and cameras)
LAYOUT = {
    "melbourne": ("rj_melbourne_2019", "models_layout_f1_2025.ini", "layout_f1_2025"),
    "portimao": ("algarve_portimao_2023", "models.ini", ""),
    "mexico-city": ("acu_mexico_2021", "models_layout_f1_2023.ini", "layout_f1_2023"),
    "bahrain": ("fn_bahrain", "models_f1.ini", "f1"),
    "baku": ("baku_2022", "models.ini", ""),
    "monaco": ("f124_monaco", "models.ini", ""),
    "austin": ("cota_2022", "models_F1.ini", "F1"),
    "silverstone": ("ks_silverstone", "models_silverstone_f1_2023.ini", "silverstone_f1_2023"),
    "hungaroring": ("rj_hungaroringacc", "models.ini", ""),
    "interlagos": ("vhe_interlagos", "models_layout_f1_2023.ini", "layout_f1_2023"),
    "istanbul": ("rj_istanbul_park", "models_1.ini", "1"),
    "jeddah": ("jeddah21", "models.ini", ""),
    "lusail": ("fn_losail", "models.ini", ""),
    "miami": ("miami_f1", "models_layout_f1_2023.ini", "layout_f1_2023"),
    "shanghai": ("shanghai_v2", "models_layout_f1_2025.ini", "layout_f1_2025"),
    "marina-bay": ("singapore_2020", "models.ini", ""),
    "spa-francorchamps": ("fn_spa", "models_gp.ini", "gp"),
    "suzuka": ("rt_suzuka", "models_layout_f1_2024.ini", "suzukagp"),
    "yas-marina": ("yas_marina_2021", "models.ini", ""),
    "spielberg": ("acu_spielberg", "models.ini", ""),
    "montreal": ("canada_2021", "models.ini", ""),
    "las-vegas": ("lasvegas23", "models.ini", ""),
    "madring": ("madrid_street_circuit_2026", "models_F1.ini", "f1"),
    "monza": ("rj_monza", "models_raceday.ini", "raceday"),
}
CELL = 240.0
SLOTS = ("txDiffuse", "txNormal", "txMaps", "txMask", "txDetail", "txDetailR", "txDetailG", "txDetailB", "txDetailA", "txDetailNM", "txNormalDetail")
SKIP = re.compile(r"^(AC_|collider)", re.I)


def ini(p):
    out, cur = [], None
    for line in p.read_text("utf8", "replace").splitlines():
        line = re.split(r"[;]", line)[0].strip()
        # Some files miss the line break before a section.
        for part in re.split(r"(?=\[[A-Z_]+\d*\])", line):
            part = part.strip()
            if part.startswith("["):
                cur = {}
                out.append((part.strip("[]"), cur))
            elif "=" in part and cur is not None:
                k, v = part.split("=", 1)
                cur[k.strip().upper()] = v.strip()
    return out


# ---- pictures: kept in the compressed form graphics cards read directly
FOUR = {b"DXT1": ("dxt1", 8), b"DXT3": ("dxt3", 16), b"DXT5": ("dxt5", 16), b"ATI2": ("bc5", 16), b"BC5U": ("bc5", 16)}
DXGI = {70: ("dxt1", 8), 71: ("dxt1", 8), 72: ("dxt1", 8), 74: ("dxt3", 16), 75: ("dxt3", 16), 76: ("dxt5", 16), 77: ("dxt5", 16), 78: ("dxt5", 16), 83: ("bc5", 16), 98: ("bc7", 16), 99: ("bc7", 16)}


def dds(b):
    """(kind, block bytes, width, height, [mip data]) for compressed pictures, else None."""
    if b[:4] != b"DDS ":
        return None
    h, w = struct.unpack_from("<2I", b, 12)
    mips = max(1, struct.unpack_from("<I", b, 28)[0])
    four, o = b[84:88], 128
    k = FOUR.get(four)
    if four == b"DX10":
        k, o = DXGI.get(struct.unpack_from("<I", b, 128)[0]), 148
    if not k:
        return None
    out, a, c = [], w, h
    for _ in range(mips):
        n = max(1, (a + 3) // 4) * max(1, (c + 3) // 4) * k[1]
        if o + n > len(b):
            break
        out.append(b[o:o + n])
        o += n
        if a == 1 and c == 1:
            break
        a, c = max(1, a // 2), max(1, c // 2)
    return (k[0], k[1], w, h, out) if out else None


def raw_dds(b, cap=1 << 20):
    """Uncompressed .dds, starting at the first stored size that fits `cap`. Pillow reads these a pixel at a time."""
    h, w = struct.unpack_from("<2I", b, 12)
    flags, _, bits, r, g, bl, a = struct.unpack_from("<I4s5I", b, 80)
    n = bits // 8
    o, mips = 128, max(1, struct.unpack_from("<I", b, 28)[0])
    while max(w, h) > cap and mips > 1:
        o, w, h, mips = o + w * h * n, max(1, w // 2), max(1, h // 2), mips - 1
    q = np.frombuffer(b, np.uint8, w * h * n, o).reshape(h, w, n).astype(np.uint32)
    v = sum(q[..., i] << (8 * i) for i in range(n))

    def ch(m, d):
        if not m:
            return np.full((h, w), d, np.uint8)
        s = (m & -m).bit_length() - 1
        return (((v & m) >> s) * 255 // (m >> s)).astype(np.uint8)
    if flags & 0x20000 or (r and not g):
        x = ch(r or 0xFF, 0)
        return Image.fromarray(np.dstack([x, x, x, ch(a, 255)]))
    return Image.fromarray(np.dstack([ch(r, 0), ch(g, 0), ch(bl, 0), ch(a, 255)]))


def opened(b, cap=1 << 20):
    if b[:4] == b"DDS " and not struct.unpack_from("<I", b, 80)[0] & 4:
        return raw_dds(b, cap)
    try:
        im = Image.open(io.BytesIO(b))
        im.load()
        return im.convert("RGBA")
    except Exception:
        return raw_dds(b)


def sized(im, wh, how):
    """Resize each channel on its own: colour under a zero alpha still counts in these pictures."""
    return im if im.size == wh else Image.merge(im.mode, [c.resize(wh, how) for c in im.split()])


def squeeze(b, cap):
    """Any picture as (kind, w, h, mips) with its longer side at most `cap`."""
    q = dds(b)
    if q and (len(q[4]) > 1 or max(q[2:4]) <= 64):
        kind, _, w, h, m = q
        while max(w, h) > cap and len(m) > 1:
            w, h, m = max(1, w // 2), max(1, h // 2), m[1:]
        if w % 4 == 0 and h % 4 == 0:
            return kind, w, h, m
    im = opened(b, cap)
    s = min(1, cap / max(im.size))
    w, h = (max(4, int(round(x * s / 4)) * 4) for x in im.size)
    im = sized(im, (w, h), Image.BOX if max(im.size) > 2 * cap else Image.LANCZOS)
    return encode(im)


def encode(im):
    w, h = im.size
    clear = im.getextrema()[3][0] < 250
    out, a, c = [], w, h
    while True:
        x = sized(im, (a, c), Image.BOX)
        x = x if clear else x.convert("RGB")
        f = io.BytesIO()
        if x.width < 4 or x.height < 4:
            x = x.resize((max(4, a), max(4, c)), Image.NEAREST)
        x.save(f, "DDS", pixel_format="DXT5" if clear else "DXT1")
        out.append(f.getvalue()[128:][: max(1, (a + 3) // 4) * max(1, (c + 3) // 4) * (16 if clear else 8)])
        if a == 1 and c == 1:
            break
        a, c = max(1, a // 2), max(1, c // 2)
    return ("dxt5" if clear else "dxt1"), w, h, out


class Pictures:
    def __init__(self, to, budget):
        self.to, self.raw, self.sheet, self.budget = to, {}, {}, budget

    def add(self, b):
        k = hashlib.sha1(b).hexdigest()[:14]
        self.raw.setdefault(k, b)
        return k

    def write(self, cap=2048):
        """One file with every picture; lowers the largest ones first until they fit the memory budget."""
        out = {}

        def one(q):
            try:
                if q[0] in self.sheet:
                    page, n = self.sheet[q[0]]
                    kind, w, h, m = encode(page)
                    return q[0], (kind, w, h, m[:n])
                return q[0], squeeze(q[1], cap)
            except Exception as e:
                print("   picture skipped:", e)
        with ThreadPoolExecutor(5) as ex:
            out.update(q for q in ex.map(one, self.raw.items()) if q)
        self.raw.clear()
        size = lambda q: sum(map(len, q[3]))  # noqa: E731
        while sum(map(size, out.values())) > self.budget and cap > 512:
            cap //= 2
            for k in sorted(out, key=lambda k: -size(out[k])):
                if sum(map(size, out.values())) <= self.budget:
                    break
                kind, w, h, m = out[k]
                if max(w, h) > cap and len(m) > 1 and w % 8 == 0 and h % 8 == 0:
                    out[k] = kind, w // 2, h // 2, m[1:]
        table, o = {}, 0
        with open(self.to, "wb") as f:
            for k, (kind, w, h, m) in out.items():
                table[k] = [kind, w, h, o, [len(x) for x in m]]
                for x in m:
                    f.write(x)
                    o += len(x)
        return table


def material(m, pics, T):
    """What the browser needs to know to draw this material, or None if it is never seen."""
    p = m["props"]
    tex = {}
    for s in SLOTS:
        n = m["tex"].get(s)
        if n and n in T:
            tex[s[2:]] = pics.add(bytes(T[n]))
    e = m["vec"].get("ksEmissive", (0, 0, 0))
    keep = {k: round(float(p[k]), 4) for k in ("ksAmbient", "ksDiffuse", "ksSpecular", "ksSpecularEXP", "ksAlphaRef", "multR", "multG", "multB", "multA", "magicMult", "detailUVMultiplier", "useDetail", "normalUVMultiplier", "diffuseMult", "detailNormalBlend", "detailNMMult", "fresnelC", "fresnelEXP", "fresnelMaxLevel", "normalMult", "alpha", "tarmacSpecularMultiplier") if k in p}
    if p.get("ksEmissive") or any(e):
        keep["glow"] = [round(float(x), 3) for x in (e if any(e) else (p["ksEmissive"],) * 3)]
    return dict(name=m["name"], shader=m["shader"], blend=m["blend"], test=m["test"], depth=m["depth"], p=keep, tex=tex)


def spin(rot):
    y, x, z = np.radians(rot)
    c, s = np.cos, np.sin
    Y = np.array([[c(y), 0, -s(y)], [0, 1, 0], [s(y), 0, c(y)]])
    X = np.array([[1, 0, 0], [0, c(x), s(x)], [0, -s(x), c(x)]])
    Z = np.array([[c(z), s(z), 0], [-s(z), c(z), 0], [0, 0, 1]])
    return Z @ X @ Y


class Blocks:
    """Triangles gathered by material, place and how far away they are worth drawing."""

    def __init__(self):
        self.b = {}

    def add(self, mat, v, n, uv, i, near, far, shadow):
        # Many models lump hundreds of objects into one mesh, so size up each separate object.
        _, weld = np.unique(np.round(v * 200).astype(np.int64) @ np.array([1, 4000037, 16000057000]), return_inverse=True)
        w, m = weld[i], int(weld.max()) + 1
        _, lab = connected_components(coo_matrix((np.ones(len(i) * 2, bool), (np.r_[w[:, 0], w[:, 1]], np.r_[w[:, 1], w[:, 2]])), (m, m)), directed=False)
        obj = lab[weld]
        lo, hi = np.full((lab.max() + 1, 3), np.inf), np.full((lab.max() + 1, 3), -np.inf)
        np.minimum.at(lo, obj, v)
        np.maximum.at(hi, obj, v)
        size = np.linalg.norm(hi - lo, axis=1)[lab[w[:, 0]]]
        # Left out once it would cover about two pixels.
        reach = np.select([size < 0.4, size < 1, size < 2.5, size < 7], [180, 450, 1000, 2000], 0)
        if far > 0:
            reach = np.where(reach > 0, np.minimum(reach, round(far)), round(far))
        c = v[i].mean(1)
        k = np.floor(c[:, [0, 2]] / CELL).astype(np.int64)
        key = ((k[:, 0] + 5000) * 10000 + k[:, 1] + 5000) * 100000 + reach
        for q in np.unique(key):
            t = i[key == q]
            u, inv = np.unique(t, return_inverse=True)
            self.b.setdefault((mat, int(q // 100000), round(near), int(q % 100000), bool(shadow)), []).append((v[u].astype("f4"), n[u].astype("f4"), uv[u], inv.reshape(-1, 3).astype("i4")))

    def write(self, path):
        rows, o = [], 0
        with open(path, "wb") as f:
            for (mat, _, near, far, shadow), parts in sorted(self.b.items(), key=lambda q: q[0]):
                base, V, N, U, I = 0, [], [], [], []
                for v, n, u, i in parts:
                    V.append(v); N.append(n); U.append(u); I.append(i + base)  # noqa: E702
                    base += len(v)
                V = np.concatenate(V).astype("<f4")
                N = np.clip(np.round(np.nan_to_num(np.concatenate(N)) * 127), -127, 127).astype("i1")
                N = np.c_[N, np.zeros(len(N), "i1")]
                U = np.nan_to_num(np.concatenate(U)).astype("<f4")
                I = np.concatenate(I).astype("<u4").ravel()  # noqa: E741
                for a in (V, U, N, I):
                    f.write(a.tobytes())
                rows.append([mat, len(V), len(I), o, near, far, int(shadow)])
                o += len(V) * 24 + len(I) * 4
        return rows


def sheets(mats, blocks, pics):
    """Pack the pictures of small signs and props into shared sheets, so they draw together."""
    mine = {}
    for k, parts in blocks.b.items():
        mine.setdefault(k[0], []).append((k, parts))
    groups = {}

    def home(uv, t):  # which copy of the repeating picture each triangle sits on
        q = uv[t]
        return np.floor(q.min(1) + 0.03), q

    def whole(p):
        o, q = home(p[2], p[3])
        return (q.max(1) - o <= 1.03).all()
    for i, m in enumerate(mats):
        if list(m["tex"]) != ["Diffuse"] or "glow" in m["p"] or re.search("Tree|Grass|Flags|UV|Reflect|Refl", m["shader"]) or i not in mine:
            continue
        parts = [p for _, q in mine[i] for p in q]
        if sum(len(p[3]) for p in parts) > 6000 or not all(whole(p) for p in parts):
            continue
        lit = m["p"].get("ksAmbient", 0.35) + m["p"].get("ksDiffuse", 0.3)
        g = (m["blend"], m["test"], m["depth"], round(np.log2(max(lit, 0.05)) * 4), m["p"].get("ksSpecular", 0) > 0.3, round(m["p"].get("ksAlphaRef", 0) * 4))
        groups.setdefault(g, []).append(i)
    made = 0
    for ids in groups.values():
        if len(ids) < 4:
            continue
        tiles = {}
        for i in ids:
            h = mats[i]["tex"]["Diffuse"]
            if h not in tiles:
                try:
                    im = opened(pics.raw[h], 512)
                except Exception:
                    continue
                w = [min(512, max(32, 2 ** int(np.ceil(np.log2(x) - 0.2)))) for x in im.size]
                tiles[h] = sized(im, tuple(w), Image.BOX if max(im.size) > 1024 else Image.LANCZOS)
        # Largest first into square slots, so every slot lines up with its own size.
        pages, spot = [], {}
        for h, im in sorted(tiles.items(), key=lambda q: -max(q[1].size)):
            a = max(im.size)
            for n, (_, free) in enumerate(pages):
                j = next((j for j, (x, y, z) in enumerate(free) if z >= a), None)
                if j is not None:
                    break
            else:
                pages.append((Image.new("RGBA", (2048, 2048)), [(0, 0, 2048)]))
                n, j = len(pages) - 1, 0
            page, free = pages[n]
            x, y, z = free.pop(j)
            while z > a:
                z //= 2
                free[j:j] = [(x + z, y, z), (x, y + z, z), (x + z, y + z, z)]
            free.sort(key=lambda q: q[2])
            page.paste(im, (x, y))
            spot[h] = (n, x, y, *im.size)
        base = len(mats)
        for n, (page, free) in enumerate(pages):
            low = min(min(im.size) for h, im in tiles.items() if spot[h][0] == n)
            key = pics.add(b"sheet%d" % (base + n) + page.tobytes()[:4096] + str(sorted(q for q in spot if spot[q][0] == n)).encode())
            pics.sheet[key] = (page, int(np.log2(low // 4)) + 1)
            mats.append({**mats[ids[0]], "name": f"signs {base + n}", "tex": {"Diffuse": key}})
        for i in ids:
            h = mats[i]["tex"]["Diffuse"]
            if h not in spot:
                continue
            n, x, y, w, hh = spot[h]
            for k, parts in mine[i]:
                del blocks.b[k]
                for v, nn, uv, t in parts:
                    o, q = home(uv, t)
                    v, nn, uv = v[t].reshape(-1, 3), nn[t].reshape(-1, 3), (q - o[:, None]).reshape(-1, 2)
                    t = np.arange(len(v), dtype="i4").reshape(-1, 3)
                    q = np.clip(uv, 0, 1) * [w - 1, hh - 1] + [x + 0.5, y + 0.5]
                    blocks.b.setdefault((base + n, *k[1:]), []).append((v, nn, (q / 2048).astype("f4"), t))
            made += 1
    used = {k[0] for k in blocks.b}
    new = {o: i for i, o in enumerate(sorted(used))}
    blocks.b = {(new[k[0]], *k[1:]): v for k, v in blocks.b.items()}
    out = [mats[o] for o in sorted(used)]
    keep = {h for m in out for h in m["tex"].values()}
    pics.raw = {h: b for h, b in pics.raw.items() if h in keep}
    return out, made


# ---- the road under the racing line
def heights(P, tri, y0):
    """Height of the surface at each point (x, z), nearest the expected height."""
    out, best = np.full(len(P), np.nan), np.full(len(P), 9.0)
    tree = cKDTree(P)
    c = tri[:, :, [0, 2]].mean(1)
    r = np.sqrt(((tri[:, :, [0, 2]] - c[:, None]) ** 2).sum(2).max(1))
    for t, hit in zip(tri, tree.query_ball_point(c, r + 0.01)):
        if not hit:
            continue
        a, b, d = t[:, [0, 2]]
        den = (b[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (b[1] - a[1])
        if abs(den) < 1e-9:
            continue
        hit = np.array(hit)
        q = P[hit] - a
        u = (q[:, 0] * (d[1] - a[1]) - (d[0] - a[0]) * q[:, 1]) / den
        v = ((b[0] - a[0]) * q[:, 1] - q[:, 0] * (b[1] - a[1])) / den
        ok = (u >= -1e-4) & (v >= -1e-4) & (u + v <= 1.0001)
        y = t[0, 1] + u * (t[1, 1] - t[0, 1]) + v * (t[2, 1] - t[0, 1])
        e = np.abs(y - y0[hit])
        # Paint sits a hair above the tarmac, so take the top of whatever is at road level.
        up = ok & (e < 1.2) & (np.isnan(out[hit]) | (y > out[hit]) & (e < 0.8) | (e < best[hit] - 0.4))
        out[hit[up]], best[hit[up]] = y[up], e[up]
    bad = np.isnan(out)
    if bad.any():
        x = np.arange(len(P))
        out[bad] = np.interp(x[bad], x[~bad], out[~bad], period=len(P)) if (~bad).any() else y0[bad]
    return out, float(bad.mean())


def curve(x, z, w):
    a = np.stack([np.roll(x, w) , np.roll(z, w)], 1); b = np.stack([x, z], 1); c = np.stack([np.roll(x, -w), np.roll(z, -w)], 1)  # noqa: E702
    l = lambda q: np.hypot(*q.T)  # noqa: E731,E741
    d = l(b - a) * l(c - b) * l(c - a)
    return 2 * ((b - a)[:, 0] * (c - a)[:, 1] - (b - a)[:, 1] * (c - a)[:, 0]) / np.maximum(d, 1e-9)


def pace(k, ds):
    """Rough speed for each point from how tight the line is, in km/h."""
    k = gaussian_filter1d(np.abs(k), 8 / ds, mode="wrap")
    v = np.minimum(93, np.sqrt(20 / np.maximum(k - 0.0042, 2e-3)))
    n = len(v)
    for i in range(2 * n, 0, -1):
        a, b = i % n, (i - 1) % n
        v[b] = min(v[b], np.sqrt(v[a] ** 2 + 2 * ds * 38))
    for i in range(2 * n):
        a, b = i % n, (i + 1) % n
        v[b] = min(v[b], np.sqrt(v[a] ** 2 + 2 * ds * max(1.0, 14 - v[a] * 0.14)))
    return v * 3.6


def dips(v, ds, deep):
    """Where the speed has a clear low point."""
    v = gaussian_filter1d(v, 5 / ds, mode="wrap")
    n = len(v)
    lo, _ = find_peaks(-np.tile(v, 3), prominence=deep, distance=max(1, int(40 / ds)))
    return np.array([i - n for i in lo if n <= i < 2 * n], int)


def settle(lap, k, ds, start):
    """Slide the car data along the line, then stretch it a little, so each slow point sits in its corner."""
    n, L = len(k), len(k) * ds
    s, v = np.array(lap["s"], float), np.array(lap["v"], float)
    s = s / max(s[-1] + v[-1] / 36, 1) * L
    want = pace(k, ds)
    real = np.interp(np.arange(n) * ds, np.r_[s, L], np.r_[v, v[0]])
    a, b = dips(real, ds, 12), dips(want, ds, 12)
    gap = lambda i, j: (i - j + n / 2) % n - n / 2  # noqa: E731
    j0 = int(round(start / ds))

    def score(j):  # how well the slow points meet, near misses counting more than far ones
        d = np.abs([gap(b, i + j)[np.abs(gap(b, i + j)).argmin()] for i in a]) * ds
        return np.minimum(d, 60).mean()
    tries = np.arange(-int(250 / ds), int(250 / ds) + 1)
    f = [score(j0 + d) + abs(d) * ds * 0.02 for d in tries]
    j = j0 + int(tries[int(np.argmin(f))])
    pins = []
    for i in a:
        g = gap(b, i + j)
        q = int(np.abs(g).argmin())
        if abs(g[q]) * ds < 55 and abs(real[i] - want[b[q]]) < 75:
            pins.append((i * ds, g[q] * ds))
    snew = s.copy()
    if len(pins) > 2:
        x, o = np.array(pins).T
        o = np.interp(np.arange(0, L, 5), x, o, period=L)
        o = gaussian_filter1d(o, 12, mode="wrap")
        off = lambda q: np.interp(q, np.arange(0, L, 5), o, period=L)  # noqa: E731
        snew = np.maximum.accumulate(s + off(s) - off(0))
        j += off(0) / ds
    left = [min(abs(gap(b, (np.interp(i * ds, s, snew) / ds + j)))) * ds for i in a]
    return [round(float(x), 2) for x in snew], float(j * ds) % L, dict(gate=round(start), used=round(j * ds), corners=len(a), pinned=len(pins), off=round(float(np.median(left)), 1), worst=round(float(max(left))), pins=[(round(a), round(b)) for a, b in pins])


def retime(cid):
    """Line the car data up again without touching the shapes."""
    p = OUT / "tracks" / cid / "track.json"
    t = json.loads(p.read_text())
    lap = json.loads((PUBLIC / f"laps/{cid}.json").read_text())["lap"]
    if lap:
        t["s"], t["start"], how = settle(lap, curve(np.array(t["x"]), np.array(t["z"]), 4), t["step"], t["gate"])
        p.write_text(json.dumps(t, separators=(",", ":")))
        print(cid, how)


def sight(cid):
    """Give every stretch of the lap a trackside camera that can really see it."""
    to = OUT / "tracks" / cid
    t = json.loads((to / "track.json").read_text())
    raw = np.memmap(to / "shapes.bin", np.uint8, "r")
    tv = t.setdefault("tv", t["cams"])
    L = np.c_[t["x"], t["y"], t["z"]]
    n = len(L)
    low = L.min(0) - [320, 20, 320]
    near = cKDTree(L[:, [0, 2]])
    box = np.array([1, 0.5, 1])

    def key(p):
        k = np.floor((p - low) / box).astype(np.int64)
        return (k[..., 0] * 8192 + k[..., 2]) * 1024 + np.clip(k[..., 1], 0, 1023)

    # Everything solid within reach of the lap, as filled 1 m cells. Wire fences and glass can be seen through.
    full = []
    for m, nv, ni, o, *_ in t["blocks"]:
        q = t["mats"][m]
        if q["blend"] or (q["test"] and "Tree" not in q["shader"]) or re.search("fence|wire|mesh|net|glass", q["name"], re.I):
            continue
        v = np.frombuffer(raw, "<f4", nv * 3, o).reshape(-1, 3)
        p = v[np.frombuffer(raw, "<u4", ni, o + nv * 24).reshape(-1, 3)].astype(float)
        p = p[near.query(p.mean(1)[:, [0, 2]], distance_upper_bound=170)[0] < 170]
        if not len(p):
            continue
        size = np.linalg.norm(p - np.roll(p, 1, 1), axis=2).max(1)
        for a, b in ((0, 1), (1, 3), (3, 8), (8, 20), (20, 60), (60, 1e9)):
            w = p[(size >= a) & (size < b)]
            k = max(1, min(60, int(np.ceil(min(b, 60) / 0.9))))
            uv = np.array([(i, j) for i in range(k + 1) for j in range(k + 1 - i)]) / k
            bary = np.c_[uv, 1 - uv.sum(1)] if k > 1 else np.full((1, 3), 1 / 3)
            for c in range(0, len(w), 1 + 2_000_000 // len(bary)):
                full.append(np.unique(key(np.einsum("kj,ijd->ikd", bary, w[c:c + 1 + 2_000_000 // len(bary)]).reshape(-1, 3))))
    full = np.unique(np.concatenate(full))
    solid = lambda p: (lambda k: full[np.minimum(np.searchsorted(full, k), len(full) - 1)] == k)(key(p))  # noqa: E731

    at = np.arange(0, n, max(1, round(8 / t["step"])))
    look = L[at] + [0, 1.1, 0]
    side = np.roll(L, -2, 0) - np.roll(L, 2, 0)
    side = np.c_[-side[:, 2], np.zeros(n), side[:, 0]] / np.hypot(side[:, 0], side[:, 2])[:, None]
    ours = [L[i] + side[i] * o + [0, h, 0] for i in range(0, n, max(1, round(75 / t["step"]))) for o, h in ((-13, 3.5), (13, 3.5), (-9, 7), (9, 7))]
    C = np.array([c[:3] for c in tv] + ours, float)
    cost = np.full((len(at), len(C)), 1e3)
    for c, eye in enumerate(C):
        d = np.linalg.norm(look - eye, axis=1)
        for i in np.where(d < (330 if c < len(tv) else 190))[0]:
            a = np.arange(1.5, d[i] - 3.5, 0.6)
            hid = bool(len(a)) and solid(eye + (look[i] - eye) * (a / d[i])[:, None]).any()
            f = at[i] / n
            own = c < len(tv) and ((tv[c][3] <= f < tv[c][4]) if tv[c][3] <= tv[c][4] else (f >= tv[c][3] or f < tv[c][4]))
            cost[i, c] = 12 * hid + d[i] / 400 + (0 if own else 0.35 if c < len(tv) else 0.7) + (2 if d[i] < 7 else 0)
    # Cheapest run of cameras round the lap; each cut costs, so shots stay long.
    best, back = cost[0].copy(), []
    for row in cost[1:]:
        j = int(best.argmin())
        cut = best[j] + 7 < best
        back.append(np.where(cut, j, np.arange(len(C))))
        best = np.where(cut, best[j] + 7, best) + row
    way = [int(best.argmin())]
    for b in reversed(back):
        way.append(int(b[way[-1]]))
    way = np.array(way[::-1])
    cuts = np.r_[0, np.where(np.diff(way))[0] + 1, len(way)]
    ends = np.r_[at, n] / n
    t["cams"] = [[*C[way[a]].round(2).tolist(), round(float(ends[a]), 5), round(float(ends[b]), 5)] for a, b in zip(cuts, cuts[1:])]
    hidden = lambda w: float((cost[np.arange(len(at)), w] >= 12).mean())  # noqa: E731
    first = [next((c for c, q in enumerate(tv) if (q[3] <= f < q[4] if q[3] <= q[4] else f >= q[3] or f < q[4])), None) for f in at / n]
    was = np.mean([c is None or cost[i, c] >= 12 for i, c in enumerate(first)])
    (to / "track.json").write_text(json.dumps(t, separators=(",", ":")))
    print(f"   {cid}: camera view blocked or missing {was:.0%} -> {hidden(way):.0%} of the lap, {len(t['cams'])} shots, {(way >= len(tv)).mean():.0%} from added cameras")


def track(cid, mods):
    t0 = time.time()
    name, models, sub = LAYOUT[cid]
    D = next((p for p in Path(mods).glob("**/" + name) if (p / models).exists()), None)
    if not D:
        return print(cid, "not found")
    to = OUT / "tracks" / cid
    to.mkdir(parents=True, exist_ok=True)
    over = {}
    for d in (D / "skins/default", D / sub / "skins/default"):
        if d.is_dir():
            over.update({f.name.lower(): f for f in d.iterdir() if f.is_file() and f.suffix.lower() in (".dds", ".png", ".jpg")})
    pics, mats, index, blocks = Pictures(to / "pictures.bin", 420 << 20), [], {}, Blocks()
    nodes, near_road, tris, seen = [], [], 0, set()
    ai = next(p for p in (D / sub / "ai/fast_lane.ai", D / "ai/fast_lane.ai") if p.exists()).read_bytes()
    k = struct.unpack_from("<4i", ai)[1]
    A = np.frombuffer(ai, "<f4", k * 5, 16).reshape(k, 5)[:, :3].astype(float)
    seg = np.hypot(*np.diff(A[:, [0, 2]], axis=0).T)
    A = A[np.r_[True, seg > 0.05]]
    tree = cKDTree(A[:, [0, 2]])
    mid = A.mean(0)
    for sec, q in ini(D / models):
        if not sec.startswith("MODEL") or "FILE" not in q:
            continue
        f = D / q["FILE"].replace("\\", "/")
        if not f.exists():
            print("   missing", q["FILE"])
            continue
        mv = lambda s: np.array([float(x or 0) for x in (q.get(s) or "0,0,0").split(",")][:3])  # noqa: E731,B023
        pos, R = mv("POSITION"), spin(mv("ROTATION"))
        if (f, tuple(pos)) in seen:
            continue
        seen.add((f, tuple(pos)))
        try:
            _, T, M, O, nd = load(f, tex=True, full=True)
        except Exception as e:
            print("   cannot read", f.name, e)
            continue
        T = {n: (over[n.lower()].read_bytes() if n.lower() in over else b) for n, b in T.items()}
        nodes += [(n.rsplit("/", 1)[-1], m[3, :3] @ R + pos) for n, m in nd]
        use = {}
        for m in O:
            if not (m["rend"] and m["vis"] and m["act"]) or not len(m["i"]) or SKIP.match(m["name"]):
                continue
            mt = M[m["mat"]]
            if not mt["tex"].get("txDiffuse") or mt["tex"]["txDiffuse"] not in T or (mt["blend"] == 1 and mt["props"].get("alpha", 1) == 0 and "alpha" in mt["props"]):
                continue
            if m["mat"] not in use:
                d = material(mt, pics, T)
                key = json.dumps({**d, "name": ""}, sort_keys=True)
                if key not in index:
                    index[key] = len(mats)
                    mats.append(d)
                use[m["mat"]] = index[key]
            v, n = m["v"] @ R + pos, m["n"] @ R
            i = m["i"][(m["i"] < len(v)).all(1)]
            # Anything parked at an absurd distance is a leftover.
            i = i[np.abs(v[i].mean(1) - mid).max(1) < 9000]
            if not len(i):
                continue
            if m.get("bones"):
                pass  # posed as stored
            tris += len(i)
            blocks.add(use[m["mat"]], v, n, m["uv"], i, m["near"], min(m["far"] or 260, 260) if mt["shader"] == "ksGrass" else m["far"], m["shadow"] and mt["blend"] != 1)
            c = v[i]
            r = np.sqrt(((c[:, :, [0, 2]] - c[:, :, [0, 2]].mean(1, keepdims=True)) ** 2).sum(2).max(1))
            e = np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0])
            flat = np.abs(e[:, 1]) > 0.8 * np.linalg.norm(e, axis=1)
            if mt["shader"] not in ("ksGrass", "ksTree") and flat.any():
                c, r = c[flat], r[flat]
                d, _ = tree.query(c[:, :, [0, 2]].mean(1))
                if (d < r + 4).any():
                    near_road.append(c[d < r + 4])

    # The lap: the model's own racing line, evened out, with the true road height under both wheels.
    q = np.vstack([A, A[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(q[:, [0, 2]], axis=0).T))]
    m = int(round(d[-1] / 1.0))
    s = np.arange(m) * d[-1] / m
    X, Y, Z = (gaussian_filter1d(np.interp(s, d, q[:, a]), 5 if a != 1 else 3, mode="wrap") for a in range(3))
    n = int(round(m / 3))
    pick = np.arange(n) * m / n
    x, y, z = (np.interp(pick, np.arange(m), a, period=m) for a in (X, Y, Z))
    ds = float(np.hypot(np.roll(x, -1) - x, np.roll(z, -1) - z).mean())
    dx, dz = np.roll(x, -1) - np.roll(x, 1), np.roll(z, -1) - np.roll(z, 1)
    le = np.hypot(dx, dz)
    nx, nz = -dz / le, dx / le
    G = np.concatenate(near_road)
    h = [heights(np.stack([x + nx * o, z + nz * o], 1), G, y) for o in (-0.8, 0.8)]
    yl, yr = (gaussian_filter1d(a, 0.7, mode="wrap") for a, _ in h)
    road, slope = (yl + yr) / 2, np.clip((yr - yl) / 1.6, -0.4, 0.4)

    gate = [p for a, p in nodes if re.fullmatch(r"AC_TIME_0(_[LR])?", a, re.I)] or [p for a, p in nodes if a.upper() == "AC_START_0"]
    start = 0.0
    if gate:
        g = np.mean(gate, 0)
        start = float(np.argmin((x - g[0]) ** 2 + (z - g[2]) ** 2) * ds)
    gate0 = start
    lap = json.loads((PUBLIC / f"laps/{cid}.json").read_text())["lap"] if (PUBLIC / f"laps/{cid}.json").exists() else None
    how = None
    if lap:
        ss, start, how = settle(lap, curve(x, z, 4), ds, start)

    cams = []
    cam = next((p for p in (D / sub / "data/cameras.ini", D / "data/cameras.ini") if p.exists()), None)
    for sec, c in ini(cam) if cam else []:
        if sec.startswith("CAMERA_") and "POSITION" in c:
            try:
                cams.append([round(float(v), 4) for v in c["POSITION"].split(",")] + [float(c.get("IN_POINT", 0)), float(c.get("OUT_POINT", 0)), float(c.get("MIN_FOV", 8)), float(c.get("MAX_FOV", 50))])
            except ValueError:
                pass
    before = len(mats)
    mats, packed = sheets(mats, blocks, pics)
    rows, table = blocks.write(to / "shapes.bin"), pics.write()
    r3 = lambda a, k=3: [round(float(v), k) for v in a]  # noqa: E731
    out = dict(step=ds, x=r3(x), y=r3(road), z=r3(z), slope=r3(slope, 4), gate=gate0, start=start, s=ss if lap else None, cams=cams, mats=mats, pics=table, blocks=rows)
    (to / "track.json").write_text(json.dumps(out, separators=(",", ":")))
    mb = lambda p: (to / p).stat().st_size >> 20  # noqa: E731
    print(f"{cid}: {tris / 1e6:.2f} M triangles, {len(rows)} blocks, {before} -> {len(mats)} materials, shapes {mb('shapes.bin')} MB, pictures {mb('pictures.bin')} MB, lap {n * ds:.0f} m, no road under {h[0][1]:.1%}, cameras {len(cams)}, {how}, {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    which = list(LAYOUT) if sys.argv[1] == "all" else sys.argv[1].split(",")
    for c in which:
        retime(c) if sys.argv[2] == "retime" else sight(c) if sys.argv[2] == "cameras" else (track(c, sys.argv[2]), sight(c))
