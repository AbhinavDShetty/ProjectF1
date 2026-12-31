"""Make the light, public copy of the car that every visitor loads.

    python backend/scripts/pack_car.py

Reads frontend/public/local/car (from bring_car.py) and writes frontend/public/car: shapes in whole numbers, squeezed,
and ordinary WebP pictures that any browser reads, phones included. There are two sets: large for standing next to the
car on the Tech page, small for laps and phones. Pictures of the race liveries load only when worn.
"""
import gzip
import io
import json
import shutil
import struct
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

PUBLIC = Path(__file__).resolve().parents[2] / "frontend/public"
FROM, TO = PUBLIC / "local/car", PUBLIC / "car"
FOUR = {"dxt1": b"DXT1", "dxt3": b"DXT3", "dxt5": b"DXT5", "bc7": b"DX10"}
COLOUR = {"Diffuse", "Detail"}


def picture(blob, row):
    """The full-size picture as RGBA."""
    kind, w, h, o, sizes = row
    n = sizes[0]
    head = b"DDS " + struct.pack("<7I", 124, 0x1007, h, w, n, 0, 1) + bytes(44) + struct.pack("<2I", 32, 4) + FOUR[kind] + bytes(20) + struct.pack("<I", 0x1000) + bytes(16)
    if kind == "bc7":
        head += struct.pack("<5I", 98, 3, 0, 1, 0)
    return Image.open(io.BytesIO(head + bytes(blob[o:o + n]))).convert("RGBA")


def save(key, im, colour, cap):
    for part, most in (("l", cap), ("s", cap // 2)):
        (TO / part / f"{key}.webp").write_bytes(webp(im, colour, most))


def webp(im, colour, cap):
    if max(im.size) > cap:
        # Shrink colour and alpha apart: here alpha is often a paint mask, not see-through.
        a, k = np.asarray(im), cap / max(im.size)
        wh = (round(im.width * k), round(im.height * k))
        im = Image.merge("RGBA", [Image.fromarray(a[..., i]).resize(wh, Image.LANCZOS) for i in range(4)])
    if im.getchannel("A").getextrema() == (255, 255):
        im = im.convert("RGB")
    b = io.BytesIO()
    small = max(im.size) <= 256
    im.save(b, "WEBP", lossless=small, quality=100 if small else 86 if colour else 92, alpha_quality=90, method=4, exact=True)
    return b.getvalue()


def shapes(c):
    """Positions in steps of a tenth of a millimetre, picture places per part, and short triangle numbers."""
    raw, out, rows = (FROM / "shapes.bin").read_bytes(), [], []
    o = 0
    for mat, nv, ni, at, grp, tag, shadow in c["parts"]:
        P = np.frombuffer(raw, "<f4", nv * 3, at).reshape(-1, 3)
        U = np.frombuffer(raw, "<f4", nv * 2, at + nv * 12).reshape(-1, 2)
        N = np.frombuffer(raw, "i1", nv * 4, at + nv * 20)
        I = np.frombuffer(raw, "<u4", ni, at + nv * 24)  # noqa: E741
        assert nv < 65536 and np.abs(P).max() < 3.27
        lo, hi = U.min(0), U.max(0)
        step = np.maximum((hi - lo) / 65535, 1e-12)
        for a in (np.round(P * 10000).astype("<i2").T, np.round((U - lo) / step).astype("<u2").T, N.reshape(-1, 4)[:, :3].T, I.astype("<u2")):
            b = a.tobytes()
            out.append(b + bytes(-len(b) % 2))
        rows.append([mat, nv, ni, o, grp, tag, shadow, [float(f"{x:.8g}") for x in (*lo, *step)]])
        o += sum(len(b) for b in out[-4:])
    (TO / "shapes.bin").write_bytes(gzip.compress(b"".join(out), 9, mtime=0))
    return rows


def main():
    c = json.loads((FROM / "car.json").read_text())
    if TO.exists():
        shutil.rmtree(TO)
    for part in "ls":
        (TO / part).mkdir(parents=True)
    use = {}
    for m in c["mats"]:
        for slot, k in m["tex"].items():
            use.setdefault(k, set()).add(slot)
    for k in c["tyres"].values():
        use.setdefault(k, set()).add("Diffuse")
    paints = {m["tex"].get("Diffuse") for m in c["mats"] if m["paint"]}
    blob = np.memmap(FROM / "pictures.bin", "u1", "r")
    todo = [(k, blob, c["pics"][k], bool(use[k] & COLOUR), 3072 if k in paints else 1024) for k in use if k in c["pics"]]
    for name, s in c["skins"].items():
        if s["pics"]:
            b = np.memmap(FROM / f"skin_{name}.bin", "u1", "r")
            todo += [(k, b, row, True, 3072) for k, row in s["pics"].items()]
    todo = list({t[0]: t for t in todo}.values())
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(lambda t: save(t[0], picture(t[1], t[2]), t[3], t[4]), todo))
    out = dict(
        mats=[{**m, "tex": {s: k for s, k in m["tex"].items() if k in c["pics"]}} for m in c["mats"]],
        parts=shapes(c), tyres=c["tyres"], pivots=c["pivots"], swing=c["swing"], skins={k: s["map"] for k, s in c["skins"].items()})
    (TO / "car.json").write_text(json.dumps(out, separators=(",", ":")))
    worn = {k for m in out["mats"] for k in m["tex"].values()}
    for part in "ls":
        size = {f.stem: f.stat().st_size for f in (TO / part).iterdir()}
        print(part, len(size), "pictures", round(sum(size.values()) / 1e6, 1), "MB, one car", round(sum(size[k] for k in worn) / 1e6, 1), "MB")
    print("shapes", round((TO / "shapes.bin").stat().st_size / 1e6, 1), "MB")


if __name__ == "__main__":
    main()
