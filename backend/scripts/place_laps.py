"""Puts each measured lap on the surveyed road, where the car's own positions say it was.

    python scripts/place_laps.py            # all surveyed circuits, or name some; run after build_laps.py

Only the lap in frontend/public/survey/<id>.bin changes, not the road. Prints how far the car was from the line beside it: more
than about 10 m anywhere means the survey has another layout than the one that was driven, and the circuit should not use it.
"""
import gzip
import json
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.feed import clean  # noqa: E402
from app.follow import follow  # noqa: E402
from scripts.build_laps import OUT, RAW, places  # noqa: E402

SURVEY = OUT.parent / "survey"


def lap_on(cid, x, z, step, gate):
    """Metres from the start every 0.1 s, the start, the usual miss and the worst one. None without a measured lap."""
    f = RAW / f"{cid}.json"
    if not f.exists():
        return None
    raw = json.loads(f.read_text())
    t = np.arange(0, raw["lap"]["lap_duration"] + 0.05, 0.1)
    car = clean(t, raw["car"], [[a, p / 10, q / 10] for a, p, q, _ in raw["loc"]])
    line, xy = np.c_[x, z], places(raw, t)
    s, start, miss, _ = follow(line, step, gate, t, car["v"] / 3.6, xy)
    # Lay the path on the line once more and look at the worst stretch.
    Q, w = line[:, 0] + 1j * line[:, 1], xy[:, 0] + 1j * xy[:, 1]
    to = Q[np.round((start + s) / step).astype(int) % len(Q)]
    for _ in range(25):
        k = np.abs(w - to) <= max(4, np.percentile(np.abs(w - to), 80))
        a, b = w[k] - w[k].mean(), to[k] - to[k].mean()
        w = to[k].mean() + (w - w[k].mean()) * (np.vdot(a, b) / np.vdot(a, a).real)
        to = Q[np.abs(w[:, None] - Q[None]).argmin(1)]
    return [round(float(q), 2) for q in s], round(start, 2), miss, float(np.abs(w - to).max())


def place(cid):
    p = SURVEY / f"{cid}.bin"
    data = gzip.decompress(p.read_bytes())
    n = struct.unpack("<I", data[:4])[0]
    head = json.loads(data[4:4 + n])
    line = head["line"]
    new = lap_on(cid, line["x"], line["z"], line["step"], line["gate"])
    if not new:
        return f"{cid}: no measured lap"
    was = line["start"]
    line["s"], line["start"] = new[:2]
    h = json.dumps(head, separators=(",", ":")).encode()
    h += b" " * (-len(h) % 4)
    p.write_bytes(gzip.compress(struct.pack("<I", len(h)) + h + data[4 + n:], 9, mtime=0))
    return f"{cid}: start {was:.0f} -> {new[1]:.0f} m, {new[2]:.1f} m beside the line, worst {new[3]:.0f} m" + (" <- ANOTHER LAYOUT?" if new[3] > 25 else "")


if __name__ == "__main__":
    for c in sys.argv[1:] or sorted(f.stem for f in SURVEY.glob("*.bin")):
        print(place(c), flush=True)
