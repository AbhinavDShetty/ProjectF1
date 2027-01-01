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
# Postgres for accounts, streaks and the podium game. Empty means a local SQLite file.
DATABASE_URL = os.environ.get("DATABASE_URL", "")

# Accounts. Codes go out through Brevo's web API or any SMTP server; with neither, they are printed in the console.
BREVO_API_KEY = os.environ.get("BREVO_API_KEY", "")
SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT") or 587)
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
MAIL_FROM = os.environ.get("MAIL_FROM", "") or SMTP_USER
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "")
# Public address of the site, such as https://apex.vercel.app. Google sends people back there.
SITE_URL = os.environ.get("SITE_URL", "").rstrip("/")
# True on a public server, where settings that matter for safety must not fall back to a developer's defaults.
LIVE = bool(os.environ.get("RENDER") or SITE_URL)
# Shared by the site and the API, so the API can tell real visitors from people calling it directly.
SITE_KEY = os.environ.get("SITE_KEY", "")
# Encrypts authenticator secrets in the database. Changing it breaks two-step sign-in for everyone who uses it.
SECRET_KEY = os.environ.get("SECRET_KEY", "")
