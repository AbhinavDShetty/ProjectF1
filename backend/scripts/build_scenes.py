"""Build the 3D track scenes: real terrain, buildings, water, woods and roads around each circuit.

    pip install -r scripts/requirements-scenes.txt
    python scripts/build_scenes.py [circuit-id ...]

Sources: circuit lines (bacinger/f1-circuits, MIT), OpenStreetMap via Overpass (ODbL),
elevation from the open Terrarium tiles, ground colours from Sentinel-2 cloudless 2016 by EOX (CC BY 4.0).
Road heights come from the surveys in public/survey or from car positions where they exist, as satellite
heights include roofs and treetops. Output goes to frontend/public/scenes.
"""
import gzip
import json
import math
import re
import struct
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from threading import Lock
from pathlib import Path

import httpx
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, gaussian_filter1d, label, map_coordinates, median_filter
from scipy.spatial import cKDTree
from shapely.geometry import LinearRing, Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import CACHE, ROOT, USER_AGENT  # noqa: E402
from scripts.build_data import rows  # noqa: E402

OUT = ROOT.parent / "frontend" / "public" / "scenes"
RAW = CACHE / "osm"
GRID, TEX, ZOOM, PHOTO = 192, 2048, 14, 1024
MAX_BUILDINGS = 3500
# On the map, but never finished in real life.
UNBUILT = {1244131504}  # Diamond Tower, Jeddah: planned at 432 m, work stopped
# Torn down since: what stands on the old road today was not there when they raced.
GONE = {"jacarepagua", "sirius"}
web = httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=httpx.Timeout(90, connect=12), follow_redirects=True)


@lru_cache(maxsize=256)
def tile(x, y):
    f = CACHE / "terrain" / f"{ZOOM}_{x}_{y}.png"
    if not f.exists():
        f.parent.mkdir(exist_ok=True)
        r = web.get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{ZOOM}/{x}/{y}.png")
        r.raise_for_status()
        f.write_bytes(r.content)
    a = np.asarray(Image.open(f).convert("RGB")).astype(float)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def spot(lat, lon):
    """Place on the world picture, in pixels of 256 to a tile."""
    n = 2 ** ZOOM * 256
    return (np.asarray(lon) + 180) / 360 * n, (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n


def sample(get, lat, lon):
    """Read a tiled layer at many places, blending between its pixels."""
    px, py = spot(lat, lon)
    x0, x1, y0, y1 = (int(v) for v in (px.min() // 256, (px.max() + 1) // 256, py.min() // 256, (py.max() + 1) // 256))
    all_ = np.vstack([np.hstack([get(x, y) for x in range(x0, x1 + 1)]) for y in range(y0, y1 + 1)])
    at = [py - y0 * 256 - 0.5, px - x0 * 256 - 0.5]
    if all_.ndim == 2:
        return map_coordinates(all_, at, order=1, mode="nearest")
    return np.stack([map_coordinates(all_[..., c], at, order=1, mode="nearest") for c in range(3)], -1)


def photo(x, y):
    f = CACHE / "sentinel" / f"{ZOOM}_{x}_{y}.jpg"
    if not f.exists():
        f.parent.mkdir(exist_ok=True)
        r = web.get(f"https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{ZOOM}/{y}/{x}.jpg")
        r.raise_for_status()
        f.write_bytes(r.content)
        time.sleep(0.1)
    return np.asarray(Image.open(f).convert("RGB")).astype(float)


one_at_a_time = Lock()


def ask(query):
    with one_at_a_time:
        return _ask(query)


def _ask(query):
    for wait in (20, 40, 60, 90, 120, 180, 240):
        # curl, because it moves on to the next address when one of the servers is down.
        run = subprocess.run(["curl", "-sS", "-m", "120", "--compressed", "-A", USER_AGENT, "-w", "\n%{http_code}",
                              "--data-urlencode", "data@-", "https://overpass-api.de/api/interpreter"],
                             input=query.encode(), capture_output=True)
        body, _, code = run.stdout.rpartition(b"\n")
        time.sleep(8)  # shared volunteer service: one request at a time, with pauses
        if code == b"200":
            return json.loads(body)
        print(f"  overpass {code.decode()} {run.stderr.decode().strip()[:80]}, waiting {wait}s", flush=True)
        time.sleep(wait)
    raise RuntimeError("Overpass is busy")


def overpass(cid, s, w, n, e):
    f = RAW / f"{cid}.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    box = f"({s:.5f},{w:.5f},{n:.5f},{e:.5f})"
    query = f"""[out:json][timeout:80];(
      way["building"]{box}; relation["building"]["type"="multipolygon"]{box};
      way["natural"~"^(water|coastline|wood|scrub)$"]{box}; relation["natural"~"^(water|wood)$"]{box};
      way["landuse"~"^(forest|grass|meadow|recreation_ground)$"]{box}; relation["landuse"="forest"]{box};
      way["leisure"~"^(park|garden|golf_course|marina)$"]{box};
      way["waterway"~"^(river|canal|riverbank)$"]{box};
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|service|raceway)(_link)?$"]{box};
    );out geom({s:.5f},{w:.5f},{n:.5f},{e:.5f}) qt;"""
    j = ask(query)
    RAW.mkdir(exist_ok=True)
    f.write_text(json.dumps(j), encoding="utf-8")
    return j


def waters(cid, osm, s, w, n, e):
    """Lakes, bays and rivers in full. The main download cuts shapes off at the map edge, which leaves the big ones open."""
    wet = [x for x in osm if x.get("tags", {}).get("natural") == "water" or x.get("tags", {}).get("waterway") == "riverbank"]
    cut = lambda x: any(p is None for g in ([x] if x["type"] == "way" else x.get("members", [])) for p in (g.get("geometry") or [None]))
    sea = any(x.get("tags", {}).get("natural") == "coastline" for x in osm)
    if not any(cut(x) for x in wet) or (sea and cid == "baku"):  # the Caspian is there as a coastline already
        return wet
    f = RAW / f"{cid}.water.json"
    if not f.exists():
        box = f"({s:.5f},{w:.5f},{n:.5f},{e:.5f})"
        f.write_text(json.dumps(ask(f"""[out:json][timeout:80];(way["natural"="water"]{box}; relation["natural"="water"]{box};
          way["waterway"="riverbank"]{box};);out geom;""")), encoding="utf-8")
    return json.loads(f.read_text(encoding="utf-8"))["elements"]


def lines_of(el, roles=("outer", "")):
    """Outer rings/lines as [(lat, lon)], joining split relation members end to end."""
    pt = lambda g: [(p["lat"], p["lon"]) for p in g if p]
    if el["type"] == "way":
        return [pt(el.get("geometry") or [])] if "" in roles else []
    parts = [pt(m.get("geometry") or []) for m in el.get("members", []) if m.get("role", "") in roles and m["type"] == "way"]
    parts, out = [p for p in parts if len(p) > 1], []
    while parts:
        cur = parts.pop()
        grew = True
        while grew and cur[0] != cur[-1]:
            grew = False
            for i, p in enumerate(parts):
                if p[0] == cur[-1]:
                    cur += p[1:]
                elif p[-1] == cur[-1]:
                    cur += p[::-1][1:]
                else:
                    continue
                parts.pop(i)
                grew = True
                break
        out.append(cur)
    return out


def metres(v):
    """'12', '12 m', '40 ft' or 40'6" in metres, or None."""
    m = re.match(r"\s*(\d+(?:[.,]\d+)?)\s*(m|ft|feet|')?", str(v or ""))
    return float(m[1].replace(",", ".")) * (0.3048 if m[2] in ("ft", "feet", "'") else 1) if m else None


def height_of(tags):
    """Mapped height, or floors, or None when the map does not say."""
    for k in ("height", "building:height", "est_height"):
        v = metres(tags.get(k))
        if v and 1 < v < 900:
            return v
    v = metres(tags.get("building:levels"))
    if v and 0 < v < 200:
        return v * 3.3 + 1
    return {"grandstand": 12, "apartments": 18, "hotel": 30, "office": 22, "industrial": 9, "warehouse": 9, "hangar": 12, "house": 6, "detached": 6,
            "terrace": 7, "garage": 3, "garages": 3, "shed": 3, "roof": 5, "hut": 3, "kiosk": 3, "carport": 3, "service": 3, "greenhouse": 4,
            "farm_auxiliary": 5, "church": 16, "stadium": 25}.get(tags.get("building"))


def smooth_loop(v, k):
    pad = np.concatenate([v[-k:], v, v[:k]])
    return np.convolve(pad, np.hanning(2 * k + 3)[1:-1] / np.hanning(2 * k + 3).sum(), "same")[k:-k]


def resample(p, step):
    p = np.vstack([p, p[:1]]) if np.hypot(*(p[0] - p[-1])) > 1 else p
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    t = np.linspace(0, d[-1], int(d[-1] / step), endpoint=False)
    return np.stack([np.interp(t, d, p[:, 0]), np.interp(t, d, p[:, 1])], 1)


def snap(p, roads):
    """Slide the line sideways onto the middle of the mapped racing road, where one runs beside it."""
    q, way = [], []
    for g in roads:
        if len(g) > 1:
            d = np.r_[0, np.cumsum(np.hypot(*np.diff(g, axis=0).T))]
            t = np.arange(0, d[-1], 1.5)
            x = np.stack([np.interp(t, d, g[:, 0]), np.interp(t, d, g[:, 1])], 1)
            if len(x) > 2:
                e = np.gradient(x, axis=0)
                q.append(x)
                way.append(e / np.maximum(np.hypot(*e.T), 1e-9)[:, None])
    if not q:
        return p
    q, way = np.vstack(q), np.vstack(way)
    t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
    t /= np.hypot(*t.T)[:, None]
    nor = np.stack([-t[:, 1], t[:, 0]], 1)
    dist, j = cKDTree(q).query(p, 12)
    near = np.full(len(p), np.nan)
    for i in range(len(p)):
        for d, k in zip(dist[i], j[i]):
            if d < 12 and abs(way[k] @ t[i]) > 0.94:
                near[i] = (q[k] - p[i]) @ nor[i]
                break
    ok = np.isfinite(near)
    if ok.mean() < 0.6:
        return p
    i = np.arange(len(p))
    off = median_filter(np.interp(i, i[ok], near[ok], period=len(p)), 9, mode="wrap")
    return p + nor * gaussian_filter1d(off, 5, mode="wrap")[:, None]


def even(p, n=720):
    p = np.vstack([p, p[:1]])
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, :2], axis=0).T))]
    t = np.linspace(0, d[-1], n, endpoint=False)
    return np.stack([np.interp(t, d, p[:, k]) for k in range(p.shape[1])], 1)


def known_heights(cid, track):
    """Measured road height for each track point, give or take one constant; None where nobody measured."""
    f, g = OUT.parent / "survey" / f"{cid}.bin", CACHE / "fast" / f"{cid}.json"
    if f.exists():
        raw = gzip.decompress(f.read_bytes())
        h = json.loads(raw[4:4 + struct.unpack("<I", raw[:4])[0]])
        src = np.stack([h["x"], h["z"], h["y"]], 1)
    elif g.exists():
        j = json.loads(g.read_text())
        a = np.array([q[1:] for q in j["loc"] if 0 <= q[0] <= j["lap"]["lap_duration"]], float) / 10
        src = np.stack([a[:, 0], -a[:, 1], a[:, 2]], 1)
    else:
        return None
    S, T = even(src), even(track)
    a, b = S[:, 0] + 1j * S[:, 1], T[:, 0] + 1j * T[:, 1]
    a, b = a - a.mean(), b - b.mean()
    c = np.fft.ifft(np.fft.fft(b) * np.conj(np.fft.fft(a)))
    k = int(np.argmax(np.abs(c)))
    fit = np.roll(a, k) * c[k] / abs(c[k])
    if np.sqrt((np.abs(fit - b) ** 2).mean()) > 45:
        return None
    # Read the height at the nearest place, among neighbours along the lap only, so crossings keep their two levels.
    y, n = np.roll(S[:, 2], k), len(a)
    w = np.arange(-25, 26)
    near = np.array([(i + w[np.argmin(np.abs(fit[(i + w) % n] - b[i]))]) % n for i in range(n)])
    y = gaussian_filter1d(y[near], 2, mode="wrap")
    return np.interp(np.arange(len(track)) / len(track) * n, np.arange(n + 1), np.r_[y, y[0]])


def build(cid, coords, direction):
    lon, lat = np.array(coords)[:, 0], np.array(coords)[:, 1]
    lat0, lon0 = (lat.min() + lat.max()) / 2, (lon.min() + lon.max()) / 2
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110540
    # Local metres: x east, z south, so north is up in plan view.
    to_m = lambda la, lo: ((lo - lon0) * kx, (lat0 - la) * ky)
    line = np.stack(to_m(lat, lon), 1)
    extent = max(np.ptp(line[:, 0]), np.ptp(line[:, 1]))
    half = extent / 2 + max(380, extent * 0.2)
    size = 2 * half
    s, n, w, e = lat0 - half / ky, lat0 + half / ky, lon0 - half / kx, lon0 + half / kx

    osm = [x for x in overpass(cid, s, w, n, e)["elements"] if x["id"] not in UNBUILT]
    races = [np.array([to_m(p["lat"], p["lon"]) for p in x["geometry"] if p]) for x in osm
             if x["type"] == "way" and x.get("tags", {}).get("highway") == "raceway" and "pit" not in str(x["tags"]).lower()]
    track = snap(resample(line, 4), races)
    # A light smoothing rounds off the straight pieces of the source line without cutting the corners.
    track = gaussian_filter1d(track, 1.8, axis=0, mode="wrap")[::2]
    length = np.hypot(*(np.roll(track, -1, 0) - track).T).sum()
    area = np.sum(track[:, 0] * np.roll(track[:, 1], -1) - np.roll(track[:, 0], -1) * track[:, 1])
    if (area > 0) != (direction == "CLOCKWISE"):  # z points south, so clockwise is positive
        track = track[::-1]

    ax = np.linspace(-half, half, GRID)
    gx, gz = np.meshgrid(ax, ax)
    H = sample(tile, lat0 - gz / ky, lon0 + gx / kx)
    # Satellite heights see roofs. Fill the ground under tall buildings from the open ground around them.
    roofs = Image.new("L", (GRID * 4, GRID * 4), 0)
    for el in osm:
        if "building" in el.get("tags", {}) and (height_of(el["tags"]) or 8) > 9:
            for ring in lines_of(el):
                if len(ring) > 3:
                    ImageDraw.Draw(roofs).polygon([((x + half) / size * GRID * 4, (z + half) / size * GRID * 4) for x, z in (to_m(*p) for p in ring)], fill=255)
    open_ = np.clip(1 - np.asarray(roofs).reshape(GRID, 4, GRID, 4).mean((1, 3)) / 255 * 1.6, 0.01, 1)
    H = gaussian_filter(H * open_, 1.4) / gaussian_filter(open_, 1.4)

    # ---- ground texture: R roads, G green (170 grass, 255 woods), B water
    px = lambda pts: [((x + half) / size * TEX, (z + half) / size * TEX) for x, z in (to_m(*p) for p in pts)]
    R, G, B = (Image.new("L", (TEX, TEX), 0) for _ in range(3))
    dr, dg, db = map(ImageDraw.Draw, (R, G, B))
    coast, buildings = [], []
    lakes = waters(cid, osm, s, w, n, e)
    for el in sorted(lakes, key=lambda x: x["type"] != "relation"):  # a big water with islands first, then small ponds
        m = Image.new("L", (TEX, TEX), 0)
        d = ImageDraw.Draw(m)
        for roles, fill in ((("outer", ""), 255), (("inner",), 0)):
            for ring in lines_of(el, roles):
                if len(ring) > 3 and ring[0] == ring[-1]:
                    d.polygon(px(ring), fill=fill)
        B.paste(255, mask=m)
    for el in osm:
        t = el.get("tags", {})
        if t.get("natural") == "water" or t.get("waterway") == "riverbank":
            continue
        inner = [[to_m(*p) for p in q[:-1]] for q in lines_of(el, ("inner",)) if len(q) > 3 and q[0] == q[-1]] if "building" in t else []
        for ring in lines_of(el):
            if len(ring) < 2:
                continue
            closed = len(ring) > 3 and ring[0] == ring[-1]
            if "building" in t:
                if closed and t.get("location") != "underground":
                    low = metres(t.get("min_height")) or (metres(t.get("building:min_level")) or 0) * 3.3
                    buildings.append([height_of(t), [to_m(*p) for p in ring[:-1]], inner, low])
            elif t.get("natural") == "coastline":
                coast.append(np.array([to_m(*p) for p in ring]))
            elif "waterway" in t:
                (t.get("tunnel") in (None, "no")) and db.line(px(ring), fill=255, width=max(2, round((metres(t.get("width")) or (14 if t["waterway"] == "river" else 7)) / size * TEX)))
            elif "highway" in t:
                wide = {"motorway": 16, "trunk": 15, "primary": 13, "secondary": 11, "tertiary": 9}.get(t["highway"].split("_")[0], 5)
                if t.get("tunnel") not in (None, "no") or t["highway"] == "raceway":
                    continue  # out of sight, or drawn as the track
                dr.line(px(ring), fill=255 if wide > 8 else 150, width=max(1, round(wide / size * TEX)))
            elif closed:
                woods = t.get("landuse") == "forest" or t.get("natural") == "wood"
                if woods:
                    dg.polygon(px(ring), fill=255)
                else:
                    g = Image.new("L", (TEX, TEX), 0)
                    ImageDraw.Draw(g).polygon(px(ring), fill=170)
                    G.paste(170, mask=Image.fromarray(((np.asarray(g) > 0) & (np.asarray(G) < 255)).astype("uint8") * 255))
    B = np.asarray(B).copy()
    if coast:
        # OSM draws coastlines with the sea on the right. Classify each cell by its nearest segment.
        a = np.vstack([c[:-1] for c in coast])
        b = np.vstack([c[1:] for c in coast])
        near = (np.abs(a) < half * 1.5).all(1)
        a, b = a[near], b[near]
        m = 256
        cx = (np.arange(m) + 0.5) / m * size - half
        sea = np.zeros((m, m), "uint8")
        if len(a):
            d = b - a
            for i, z in enumerate(cx):
                p = np.stack([cx, np.full(m, z)], 1)[:, None]
                u = np.clip(((p - a) * d).sum(2) / np.maximum((d * d).sum(1), 1e-9), 0, 1)
                gap = p - (a + u[..., None] * d)
                dist = (gap ** 2).sum(2)
                # At a shared vertex two segments tie: trust the one the point is most square to.
                side = d[:, 0] * gap[..., 1] - d[:, 1] * gap[..., 0]
                tie = dist <= dist.min(1, keepdims=True) + 1e-6
                j = np.argmax(np.where(tie, np.abs(side) / np.hypot(*d.T), -1), 1)
                sea[i] = (side[np.arange(m), j] > 0) * 255
        sea = Image.fromarray(sea).resize((TEX, TEX), Image.BILINEAR)
        B = np.maximum(B, (np.asarray(sea) > 127).astype("uint8") * 255)
    tex = np.stack([np.asarray(R), np.where(B > 0, 0, np.asarray(G)), B], 2)

    # ---- sit the track on the ground, then shape the ground to the track
    def ground(x, z):
        gx, gz = (x + half) / size * (GRID - 1), (z + half) / size * (GRID - 1)
        i, j = np.clip(gz.astype(int), 0, GRID - 2), np.clip(gx.astype(int), 0, GRID - 2)
        fz, fx = gz - i, gx - j
        return (H[i, j] * (1 - fx) + H[i, j + 1] * fx) * (1 - fz) + (H[i + 1, j] * (1 - fx) + H[i + 1, j + 1] * fx) * fz

    raw = ground(track[:, 0], track[:, 1])
    ty = known_heights(cid, track)
    if ty is None:
        ty, seen = smooth_loop(median_filter(raw, 25, mode="wrap"), 14), "satellite heights"
    else:
        ty, seen = ty + np.percentile(raw - ty, 35), "measured heights"
        # Bring the country around down, or up, to meet the measured road; the correction fades with distance.
        far, j = cKDTree(track).query(np.stack([gx.ravel(), gz.ravel()], 1), 40)
        k = 1 / (far + 30) ** 2
        gap = gaussian_filter1d(ty - raw, 6, mode="wrap")
        H = H + ((gap[j] * k).sum(1) / k.sum(1) * np.exp(-(far[:, 0] / 700) ** 2)).reshape(GRID, GRID)
    wet = tex[..., 2][np.linspace(0, TEX - 1, GRID).astype(int)][:, np.linspace(0, TEX - 1, GRID).astype(int)] > 0
    level = min(ty.min() - 1.5, float(np.median(H[wet]))) if wet.any() else None
    if level is not None and coast:
        level = max(level, ty.min() - 6)  # a harbour wall, not a cliff
    if level is not None and coast:
        H[wet] = level  # sea floor values and noise would poke through
    elif level is not None:
        # Every lake lies flat at its own level; a river that falls along its way is only smoothed.
        lakes_, n_ = label(wet, np.ones((3, 3)))
        for k in range(1, n_ + 1):
            q = lakes_ == k
            lo, mid, hi = np.percentile(H[q], [10, 35, 90])  # not the extremes: bridges and noise reach those
            # Judge by the broad level, since noise alone can reach ten metres beside tall buildings.
            wide = gaussian_filter(np.where(q, np.clip(H, lo, hi), 0.0), 8) / np.maximum(gaussian_filter(q.astype(float), 8), 1e-6)
            H[q] = mid if np.ptp(wide[q]) < 9 else wide[q]
    X, Z = np.meshgrid(ax, ax)
    d2 = np.full((GRID, GRID), 1e18)
    ny = np.zeros((GRID, GRID))
    for (x, z), y in zip(track[::2], ty[::2]):
        q = (X - x) ** 2 + (Z - z) ** 2
        k = q < d2
        d2[k], ny[k] = q[k], y
    cell = size / (GRID - 1)
    mix = np.clip(1 - (np.sqrt(d2) - cell * 1.6) / (cell * 3), 0, 1)
    H = H * (1 - mix) + (ny - 0.8) * mix

    base = float(H.min())
    lot = Polygon([(-half * 0.985, -half * 0.985), (half * 0.985, -half * 0.985), (half * 0.985, half * 0.985), (-half * 0.985, half * 0.985)])
    shapes = []
    for h, ring, holes, low in buildings:
        g = Polygon(ring, [q for q in holes if Polygon(q).within(Polygon(ring).buffer(0.1))]) if len(ring) > 2 else None
        if g is not None:
            g = g if g.is_valid else g.buffer(0)
            if g.area > 6 and g.within(lot):
                shapes.append([h, g, low])
    # Where the map gives no height, take it from the neighbours that have one, small buildings staying small.
    told = [(g.centroid.x, g.centroid.y, h) for h, g, _ in shapes if h]
    tree = cKDTree([q[:2] for q in told]) if len(told) > 8 else None
    for q in shapes:
        if not q[0]:
            a, h = q[1].area, 7
            if tree is not None:
                d, j = tree.query([q[1].centroid.x, q[1].centroid.y], 7)
                if d[3] < 250:
                    h = float(np.median([told[i][2] for i in j]))
            q[0] = 3 if a < 35 else min(h, 7) if a < 120 else min(h, 12) if a < 250 else min(h, 30)
    # Nothing may stand on the racing road. What really crosses it becomes a bridge with air underneath.
    lane = LinearRing(track).buffer(8)
    solid, bridges = [], []
    for h, g, low in shapes:
        hit = g.intersection(lane) if g.intersects(lane) else None
        if hit is None or hit.is_empty:
            (bridges if low > 2 else solid).append((h, g, low))
            continue
        if cid in GONE:
            if hit.area < g.area * 0.1:
                solid.append((h, g.difference(lane), 0))
            continue
        solid.append((h, g.difference(lane), 0))
        crossed = [q for q in getattr(hit, "geoms", [hit]) if q.area > 60 and q.intersects(LinearRing(track))]
        bridges += [(max(h, 9), q, 6.5) for q in crossed]
    T = cKDTree(track)
    flat = [(h, q, low) for h, g, low in solid for q in getattr(g, "geoms", [g]) if q.geom_type == "Polygon" and q.area > 6]
    rank = lambda b: b[1].area * b[0] / (120 + T.query([b[1].centroid.x, b[1].centroid.y])[0])  # big and near the track first
    keep = sorted(flat, key=rank, reverse=True)[:MAX_BUILDINGS]

    def encode(h, g, low=None):
        g = g.simplify(0.6)
        ring = list(g.exterior.coords)[:-1]
        for hole in sorted(g.interiors, key=lambda q: min(q.coords)[0]):  # join courtyards to the outline by a slit
            q = list(hole.coords)[:-1]
            if Polygon(q).area < 60:
                continue
            i, j = min(((i, j) for i in range(len(ring)) for j in range(len(q))), key=lambda k: math.dist(ring[k[0]], q[k[1]]))
            if Polygon(ring).exterior.is_ccw == LinearRing(q).is_ccw:
                q = q[::-1]
                j = len(q) - 1 - j
            ring = ring[:i + 1] + q[j:] + q[:j + 1] + ring[i:]
        r = [(round(x * 2), round(z * 2)) for x, z in ring]
        r = [p for i, p in enumerate(r) if p != r[i - 1]]
        if len(r) < 3:
            return None
        c = np.array(g.representative_point().coords[0])
        y = float(ground(c[:1], c[1:])[0])
        if low is not None:
            y = float(ty[T.query(c)[1]]) if T.query(c)[0] < 30 else y
        return [round(h * 2), round((y - base) * 10)] + ([round(low * 2)] if low is not None else []) + [int(v) for p in r for v in p]

    enc = [q for q in (encode(h, g) for h, g, _ in keep) if q]
    over = [q for q in (encode(*b) for b in ((h, q, low) for h, g, low in bridges for q in getattr(g, "geoms", [g]) if q.geom_type == "Polygon")) if q]
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray(tex.astype("uint8")).quantize(12, dither=Image.Dither.NONE).save(OUT / f"{cid}.png", optimize=True)
    ax = (np.arange(PHOTO) + 0.5) / PHOTO * size - half
    gx, gz = np.meshgrid(ax, ax)
    rgb = sample(photo, lat0 - gz / ky, lon0 + gx / kx)
    Image.fromarray(np.clip(rgb, 0, 255).astype("uint8")).save(OUT / f"{cid}.webp", quality=72, method=6)
    scene = {
        "size": round(size, 1), "grid": GRID, "h": [int(round((v - base) * 10)) for v in H.ravel()],
        "water": None if level is None else round((level - base) * 10),
        "track": [[round(float(x), 1), round(float(y) - base, 1), round(float(z), 1)] for (x, z), y in zip(track, ty)],
        "climb": round(float(np.ptp(ty))), "buildings": enc, "over": over,
    }
    (OUT / f"{cid}.json").write_text(json.dumps(scene, separators=(",", ":")), encoding="utf-8")
    return f"{cid}: {length / 1000:.2f} km, {size / 1000:.1f} km wide, {len(enc)}/{len(buildings)} buildings, {len(over)} overhead, {seen}, climb {scene['climb']} m, " \
           f"{'water' if level is not None else 'dry'}, {(OUT / f'{cid}.json').stat().st_size // 1024}+{(OUT / f'{cid}.png').stat().st_size // 1024} KB"


def main():
    geo = web.get("https://cdn.jsdelivr.net/gh/bacinger/f1-circuits@master/f1-circuits.geojson").raise_for_status().json()
    circuits, jobs = rows("select id,latitude,longitude,direction from circuit"), {}
    for f in geo["features"]:
        c = f["geometry"]["coordinates"]
        lo, la = np.mean(c, 0)
        best = min(circuits, key=lambda k: (k["latitude"] - la) ** 2 + (k["longitude"] - lo) ** 2)
        if math.hypot(best["latitude"] - la, best["longitude"] - lo) < 0.15:
            jobs["las-vegas" if f["properties"]["id"] == "us-2023" else best["id"]] = (c, best["direction"])
        else:
            print("no match:", f["properties"]["Name"])
    want = sys.argv[1:] or [c for c in jobs if not (OUT / f"{c}.json").exists()]

    def one(cid):
        try:
            print(build(cid, *jobs[cid]), flush=True)
        except Exception as ex:
            print(f"FAILED {cid}: {ex!r}", flush=True)

    with ThreadPoolExecutor(1 if any(not (RAW / f"{c}.json").exists() for c in want) else 3) as pool:
        list(pool.map(one, want))
    (OUT / "index.json").write_text(json.dumps(sorted(p.stem for p in OUT.glob("*.json") if p.stem != "index")))


if __name__ == "__main__":
    main()
