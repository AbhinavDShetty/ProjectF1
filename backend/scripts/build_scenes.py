"""Build the 3D track scenes: real terrain, buildings, water, woods and roads around each circuit.

    pip install -r scripts/requirements-scenes.txt
    python scripts/build_scenes.py [circuit-id ...]

Sources: circuit lines (bacinger/f1-circuits, MIT), OpenStreetMap via Overpass (ODbL),
elevation from the open Terrarium tiles. Output goes to frontend/public/scenes.
"""
import io
import json
import math
import subprocess
import sys
import time
from functools import lru_cache
from pathlib import Path

import httpx
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import CACHE, ROOT, USER_AGENT  # noqa: E402
from scripts.build_data import rows  # noqa: E402

OUT = ROOT.parent / "frontend" / "public" / "scenes"
RAW = CACHE / "osm"
GRID, TEX, ZOOM = 160, 1024, 14
MAX_BUILDINGS = 3500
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


def elevation(lat, lon):
    n = 2 ** ZOOM
    px = (lon + 180) / 360 * n * 256
    py = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n * 256
    return tile(int(px // 256), int(py // 256))[int(py % 256), int(px % 256)]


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
    for wait in (20, 40, 60, 90, 120, 180, 240):
        # curl, because it moves on to the next address when one of the servers is down.
        run = subprocess.run(["curl", "-sS", "-m", "120", "--compressed", "-A", USER_AGENT, "-w", "\n%{http_code}",
                              "--data-urlencode", "data@-", "https://overpass-api.de/api/interpreter"],
                             input=query.encode(), capture_output=True)
        body, _, code = run.stdout.rpartition(b"\n")
        time.sleep(8)  # shared volunteer service: one request at a time, with pauses
        if code == b"200":
            j = json.loads(body)
            RAW.mkdir(exist_ok=True)
            f.write_text(json.dumps(j), encoding="utf-8")
            return j
        print(f"  overpass {code.decode()} {run.stderr.decode().strip()[:80]}, waiting {wait}s", flush=True)
        time.sleep(wait)
    raise RuntimeError("Overpass is busy")


def lines_of(el):
    """Outer rings/lines as [(lat, lon)], joining split relation members end to end."""
    pt = lambda g: [(p["lat"], p["lon"]) for p in g if p]
    if el["type"] == "way":
        return [pt(el.get("geometry") or [])]
    parts = [pt(m.get("geometry") or []) for m in el.get("members", []) if m.get("role") in ("outer", "") and m["type"] == "way"]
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


def height_of(tags):
    for k, f in (("height", 1), ("building:height", 1), ("building:levels", 3.3)):
        try:
            v = float(str(tags.get(k, "")).split()[0].replace("m", "").replace(",", ".")) * f
            if 1 < v < 900:
                return v
        except (ValueError, IndexError):
            pass
    return {"grandstand": 14, "apartments": 18, "hotel": 30, "office": 22, "commercial": 14, "industrial": 9, "warehouse": 9,
            "house": 6, "garage": 3, "garages": 3, "shed": 3, "roof": 6, "hut": 3}.get(tags.get("building"), 8)


def smooth_loop(v, k):
    pad = np.concatenate([v[-k:], v, v[:k]])
    return np.convolve(pad, np.hanning(2 * k + 3)[1:-1] / np.hanning(2 * k + 3).sum(), "same")[k:-k]


def resample(p, step=10):
    p = np.vstack([p, p[:1]]) if np.hypot(*(p[0] - p[-1])) > 1 else p
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    n = max(200, int(d[-1] / step))
    t = np.linspace(0, d[-1], n, endpoint=False)
    # Two light smoothing passes round off the straight segments of the source line.
    q = np.stack([np.interp(t, d, p[:, 0]), np.interp(t, d, p[:, 1])], 1)
    return np.stack([smooth_loop(q[:, 0], 3), smooth_loop(q[:, 1], 3)], 1), d[-1]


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

    track, length = resample(line)
    area = np.sum(track[:, 0] * np.roll(track[:, 1], -1) - np.roll(track[:, 0], -1) * track[:, 1])
    if (area > 0) != (direction == "CLOCKWISE"):  # z points south, so clockwise is positive
        track = track[::-1]

    osm = overpass(cid, s, w, n, e)["elements"]
    ax = np.linspace(-half, half, GRID)
    H = np.array([[elevation(lat0 - z / ky, lon0 + x / kx) for x in ax] for z in ax])
    for _ in range(3):  # 30 m satellite data is speckled, especially over cities
        P = np.pad(H, 1, mode="edge")
        H = (P[1:-1, 1:-1] * 4 + P[:-2, 1:-1] * 2 + P[2:, 1:-1] * 2 + P[1:-1, :-2] * 2 + P[1:-1, 2:] * 2
             + P[:-2, :-2] + P[:-2, 2:] + P[2:, :-2] + P[2:, 2:]) / 16

    # ---- ground texture: R roads, G green (170 grass, 255 woods), B water
    px = lambda pts: [((x + half) / size * TEX, (z + half) / size * TEX) for x, z in (to_m(*p) for p in pts)]
    R, G, B = (Image.new("L", (TEX, TEX), 0) for _ in range(3))
    dr, dg, db = map(ImageDraw.Draw, (R, G, B))
    coast, buildings = [], []
    for el in osm:
        t = el.get("tags", {})
        for ring in lines_of(el):
            if len(ring) < 2:
                continue
            closed = len(ring) > 3 and ring[0] == ring[-1]
            if "building" in t:
                if closed:
                    buildings.append((height_of(t), [to_m(*p) for p in ring[:-1]]))
            elif t.get("natural") == "coastline":
                coast.append(np.array([to_m(*p) for p in ring]))
            elif t.get("natural") == "water" or t.get("waterway") == "riverbank":
                if closed:
                    db.polygon(px(ring), fill=255)
            elif "waterway" in t:
                db.line(px(ring), fill=255, width=max(2, int(14 / size * TEX)))
            elif "highway" in t:
                wide = {"motorway": 16, "trunk": 15, "primary": 13, "secondary": 11, "tertiary": 9}.get(t["highway"].split("_")[0], 5)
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

    ty = smooth_loop(ground(track[:, 0], track[:, 1]), 9)
    wet = tex[..., 2][np.linspace(0, TEX - 1, GRID).astype(int)][:, np.linspace(0, TEX - 1, GRID).astype(int)] > 0
    level = min(ty.min() - 1.5, float(np.median(H[wet]))) if wet.any() else None
    if level is not None:
        # Sea floor values and noise would poke through: flatten water just under its level.
        H[wet] = np.minimum(H[wet], np.maximum(level, H[wet])) if not coast else level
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
    inside = lambda ring: all(abs(x) < half * 0.985 and abs(z) < half * 0.985 for x, z in ring)
    T = track[::3]

    def rank(b):
        c = np.mean(b[1], 0)
        r = np.array(b[1])
        a = abs(np.sum(r[:, 0] * np.roll(r[:, 1], -1) - np.roll(r[:, 0], -1) * r[:, 1])) / 2
        return a * b[0] / (120 + np.sqrt(((T - c) ** 2).sum(1).min()))  # big and near the track first

    keep = sorted((b for b in buildings if len(b[1]) >= 3 and inside(b[1])), key=rank, reverse=True)[:MAX_BUILDINGS]
    enc = []
    for h, ring in keep:
        r = [(round(x * 2), round(z * 2)) for x, z in ring]
        r = [p for i, p in enumerate(r) if p != r[i - 1]]
        # Drop points that barely bend the outline.
        r = [p for i, p in enumerate(r) if len(r) <= 4 or abs(
            (p[0] - r[i - 1][0]) * (r[(i + 1) % len(r)][1] - p[1]) - (p[1] - r[i - 1][1]) * (r[(i + 1) % len(r)][0] - p[0])) > 6]
        if len(r) >= 3:
            c = np.mean(r, 0) / 2
            y = float(ground(np.array([c[0]]), np.array([c[1]]))[0])
            enc.append([round(h * 2), round((y - base) * 10)] + [int(v) for p in r for v in p])
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray(tex.astype("uint8")).quantize(12, dither=Image.Dither.NONE).save(OUT / f"{cid}.png", optimize=True)
    scene = {
        "size": round(size, 1), "grid": GRID, "h": [int(round((v - base) * 10)) for v in H.ravel()],
        "water": None if level is None else round((level - base) * 10),
        "track": [[round(float(x), 1), round(float(y) - base, 1), round(float(z), 1)] for (x, z), y in zip(track, ty)],
        "climb": round(float(np.ptp(ty))), "buildings": enc,
    }
    (OUT / f"{cid}.json").write_text(json.dumps(scene, separators=(",", ":")), encoding="utf-8")
    return f"{cid}: {length / 1000:.2f} km, {size / 1000:.1f} km wide, {len(enc)}/{len(buildings)} buildings, climb {scene['climb']} m, " \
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

    for cid in want:
        one(cid)
    (OUT / "index.json").write_text(json.dumps(sorted(p.stem for p in OUT.glob("*.json") if p.stem != "index")))


if __name__ == "__main__":
    main()
