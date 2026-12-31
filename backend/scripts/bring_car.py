"""Turn a car model you own into a fast local copy for "Fly a lap".

    python backend/scripts/bring_car.py "E:/mods/content/cars/mercedes_w17"

Writes frontend/public/local/car/, which git ignores. For this computer only, like the tracks in
bring_track.py: the model, liveries and logos belong to their makers.
"""
import json
import re
import struct
import sys
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from bring_track import OUT, Pictures, material  # noqa: E402
from kn5_read import load  # noqa: E402

# Moving parts, looked up from the inside out. Everything else belongs to the body.
MOVES = ["WHEEL_LF", "WHEEL_RF", "WHEEL_LR", "WHEEL_RR", "SUSP_LF", "SUSP_RF", "SUSP_LR", "SUSP_RR", "DISC_LF", "DISC_RF", "DISC_LR", "DISC_RR", "STEER_HR", "R_ATV2", "R_ATV1", "F_ATV1", "F_ATV2"]
HIDE = re.compile(r"CINTURE_OFF|STEER_LR|COCKPIT_LR|_BLUR", re.I)
TYRES = {"SOFT": "Soft", "MEDIUM": "Medium", "HARD": "Hard", "INTERMEDIATE": "VisualInt", "WET": "VisualWet"}


def swing(f):
    """First and last pose of each part in an animation: turn (x, y, z, w) and place."""
    b, out = f.read_bytes(), {}
    ver, n = struct.unpack_from("<2i", b)
    o = 8
    for _ in range(n):
        k = struct.unpack_from("<i", b, o)[0]
        name = b[o + 4:o + 4 + k].decode()
        o += 4 + k
        k = struct.unpack_from("<i", b, o)[0]
        a = np.frombuffer(b, "<f4", k * 10, o + 4).reshape(k, 10)
        o += 4 + k * 40
        if k:
            out[name] = [a[0, :4].tolist(), a[-1, :4].tolist()]
    return out


def livery(job):
    name, files, to = job
    p = Pictures(Path(to) / f"skin_{name}.bin", 300 << 20)
    ids = {Path(f).name.lower(): p.add(Path(f).read_bytes()) for f in files}
    return name, p.write(cap=4096), ids


def main(folder):
    D, to = Path(folder), OUT / "car"
    to.mkdir(parents=True, exist_ok=True)
    model = max(D.glob("*.kn5"), key=lambda p: p.stat().st_size)
    _, T, M, O, N = load(model, tex=True, full=True)  # noqa: E741
    at = {n.rsplit("/", 1)[-1]: m for n, m in N}
    move = swing(D / "animations/car_wing.ksanim")
    pics = Pictures(to / "pictures.bin", 600 << 20)
    skins = {}
    for d in sorted((D / "skins").iterdir()):
        skins[d.name] = {f.name.lower(): f for f in d.iterdir() if f.suffix.lower() == ".dds"}
    painted = set().union(*skins.values()) if skins else set()
    base = next(iter(skins.values()), {})
    T = {n: (base[n.lower()].read_bytes() if n.lower() in base else bytes(b)) for n, b in T.items()}
    mats, use, parts = [], {}, {}
    for m in O:
        if not (m["rend"] and m["vis"] and m["act"]) or HIDE.search(m["path"]):
            continue
        where = m["path"].split("/")
        grp = next((g for g in MOVES if g in where), "BODY")
        who = "russell" if "A_Russell" in where else "antonelli" if "B_Antonelli" in where else "leds" if "rear_leds" in where else ""
        if m["mat"] not in use:
            mt = M[m["mat"]]
            use[m["mat"]] = len(mats)
            d = material(mt, pics, T)
            n = mt["tex"].get("txDiffuse", "")
            d["paint"] = n.lower() if n.lower() in painted else None
            d["tyre"] = mt["name"].startswith("TIRE")
            mats.append(d)
        piv = at[grp][3, :3] if grp in at else np.zeros(3)
        v, n = m["v"] - piv, m["n"]
        if grp in move:  # store the part unturned, so the animation's poses apply directly
            R = at[grp][:3, :3]
            v, n = v @ np.linalg.inv(R), n @ np.linalg.inv(R)
        parts.setdefault((use[m["mat"]], grp, who, bool(m["shadow"])), []).append((v, n, m["uv"], m["i"]))
    rows, o = [], 0
    with open(to / "shapes.bin", "wb") as f:
        for (mat, grp, who, sh), ps in parts.items():
            b, I = 0, []  # noqa: E741
            for v, _, _, i in ps:
                I.append(i + b)
                b += len(v)
            V, Nn, U = (np.concatenate([p[k] for p in ps]) for k in range(3))
            Nn = np.c_[np.clip(np.round(Nn / np.maximum(np.linalg.norm(Nn, axis=1, keepdims=True), 1e-9) * 127), -127, 127), np.zeros(len(Nn))]
            I = np.concatenate(I).ravel()  # noqa: E741
            for a in (V.astype("<f4"), U.astype("<f4"), Nn.astype("i1"), I.astype("<u4")):
                f.write(a.tobytes())
            rows.append([mat, len(V), len(I), o, grp, who, int(sh)])
            o += len(V) * 24 + len(I) * 4
    tyres = {}
    z = D / "extension/tyres.zip"
    if z.exists():
        with zipfile.ZipFile(z) as q:
            names = {n.lower(): n for n in q.namelist()}
            tyres = {k: pics.add(q.read(names[v.lower() + ".dds"])) for k, v in TYRES.items() if v.lower() + ".dds" in names}
    out = dict(mats=mats, parts=rows, pics=pics.write(cap=4096), tyres=tyres, pivots={g: at[g][3, :3].round(5).tolist() for g in MOVES if g in at}, swing=move, skins={})
    # Each livery is its own file, so only the one in use is loaded.
    first = {n: f.read_bytes() for n, f in base.items()}
    paints = {m["paint"] for m in mats}
    jobs = []
    for k, (name, files) in enumerate(skins.items()):
        out["skins"][name] = dict(pics={}, map={})
        mine = [str(f) for n, f in files.items() if n in paints and k and f.read_bytes() != first.get(n)]
        if mine:
            jobs.append((name, mine, str(to)))
    with ProcessPoolExecutor(4) as ex:
        for name, table, ids in ex.map(livery, jobs):
            out["skins"][name] = dict(pics=table, map=ids)
    (to / "car.json").write_text(json.dumps(out, separators=(",", ":")))
    print(len(rows), "parts", sum(r[2] for r in rows) // 3, "triangles", {p.name: p.stat().st_size >> 20 for p in to.iterdir()})


if __name__ == "__main__":
    main(sys.argv[1])
