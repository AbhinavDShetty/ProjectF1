import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CACHE = DATA / "cache"
CACHE.mkdir(parents=True, exist_ok=True)

_env = ROOT / ".env"
if _env.exists():
    for line in _env.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())

F1DB_PATH = DATA / "f1db.db"
WIKIMEDIA_CONTACT = os.environ.get("WIKIMEDIA_CONTACT", "")
OPENF1_USERNAME = os.environ.get("OPENF1_USERNAME", "")
OPENF1_PASSWORD = os.environ.get("OPENF1_PASSWORD", "")

# Generic client name for every service except Wikimedia.
USER_AGENT = "f1-dashboard/0.1"
F1DB_REPO = "https://cdn.jsdelivr.net/gh/f1db/f1db"
JOLPICA = "https://api.jolpi.ca/ergast/f1"
OPENF1 = "https://api.openf1.org/v1"

# Rain over the race window that counts as a wet race.
WET_MM = 1.0
# Postgres for the podium game. Empty means a local SQLite file.
DATABASE_URL = os.environ.get("DATABASE_URL", "")
