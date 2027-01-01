"""Protection shared by every route: who is asking, where the request came from, rate limits, secrets, and authenticator codes."""
import base64
import hashlib
import hmac
import logging
import re
import secrets
import struct
import time
from collections import defaultdict, deque
from functools import lru_cache
from urllib.parse import quote, urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from fastapi.responses import JSONResponse

from . import config

log = logging.getLogger("uvicorn.error")
_hits = defaultdict(deque)
PRIVATE = ("/api/auth", "/api/account", "/api/me")
MAX_BODY = 64 * 1024


# ---------------------------------------------------------------- who is asking
def from_site(req):
    """True if the website itself passed this request on. Anyone can call the API's own address and claim to be any visitor."""
    return bool(config.SITE_KEY) and hmac.compare_digest(req.headers.get("x-apex-key", "").encode(), config.SITE_KEY.encode())


def who(req):
    """The visitor's network address, for rate limits."""
    if from_site(req) and req.headers.get("x-apex-ip"):
        return req.headers["x-apex-ip"]
    if config.LIVE:
        return req.client.host if req.client else ""
    return (req.headers.get("x-forwarded-for") or (req.client.host if req.client else "")).split(",")[0].strip()


def limit(key, most, span, say="Too many attempts. Wait a few minutes and try again."):
    """At most `most` calls per `span` seconds for a key."""
    now = time.time()
    if len(_hits) > 20000:  # forget idle visitors
        for k in [k for k, q in _hits.items() if not q or q[-1] < now - 3600]:
            del _hits[k]
    q = _hits[key]
    while q and q[0] < now - span:
        q.popleft()
    if len(q) >= most:
        raise HTTPException(429, say)
    q.append(now)


def secure(req):
    return (req.headers.get("x-forwarded-proto") or req.url.scheme).split(",")[0].strip() == "https"


def device(req):
    """A plain name for the browser and system, such as "Chrome on Windows". Nothing finer is kept."""
    ua = req.headers.get("user-agent", "")
    first = lambda pairs, other: next((n for p, n in pairs if re.search(p, ua)), other)
    return first([(r"Edg", "Edge"), (r"OPR|Opera", "Opera"), (r"SamsungBrowser", "Samsung Internet"), (r"Firefox|FxiOS", "Firefox"), (r"Chrome|CriOS", "Chrome"), (r"Safari", "Safari")], "A browser") \
        + " on " + first([(r"iPhone", "iPhone"), (r"iPad", "iPad"), (r"Android", "Android"), (r"Windows", "Windows"), (r"Mac OS", "Mac"), (r"CrOS", "ChromeOS"), (r"Linux", "Linux")], "an unknown device")


# ---------------------------------------------------------------- every request
def same_site(req):
    """Whether a change was asked for by our own pages. Another site's page cannot hide where it runs from."""
    if req.headers.get("sec-fetch-site") == "cross-site":
        return False
    origin = req.headers.get("origin")
    if origin is None:
        return True  # not a browser, so no one's cookies are at stake
    host = urlsplit(origin).netloc
    return bool(host) and host in {urlsplit(config.SITE_URL).netloc, req.headers.get("x-forwarded-host"), req.headers.get("host")}


async def gate(req, call_next):
    path, writes = req.url.path, req.method not in ("GET", "HEAD", "OPTIONS")
    private = path.startswith(PRIVATE)
    no = lambda code, say: JSONResponse({"detail": say}, code)
    size = req.headers.get("content-length", "0")
    if writes and not same_site(req):
        res = no(403, "That request did not come from this site.")
    elif config.SITE_KEY and (writes or private) and not from_site(req):
        res = no(403, "Use the website for this.")
    elif not size.isdigit() or int(size) > MAX_BODY:
        res = no(413, "That is too much data.")
    else:
        res = await call_next(req)
    res.headers["X-Content-Type-Options"] = "nosniff"
    res.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    res.headers["Referrer-Policy"] = "same-origin"
    if secure(req):
        res.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    if private or writes:
        res.headers["Cache-Control"] = "no-store"
    return res


def warn():
    """Say at start-up what an online site still lacks."""
    if not config.LIVE:
        return
    for ok, say in ((config.DATABASE_URL, "DATABASE_URL is empty: accounts are lost at every restart"),
                    (config.SITE_KEY, "SITE_KEY is empty: rate limits can be dodged by calling the API directly"),
                    (config.SITE_URL, "SITE_URL is empty: Google sign-in will not work"),
                    (config.SECRET_KEY, "SECRET_KEY is empty: two-step sign-in is switched off"),
                    (config.BREVO_API_KEY or config.SMTP_HOST, "No email service: nobody can create an account with a password")):
        if not ok:
            log.warning("SETUP: %s", say)


# ---------------------------------------------------------------- secrets kept in the database
@lru_cache(1)
def _box():
    key = config.SECRET_KEY
    if not key:
        if config.LIVE:
            raise HTTPException(503, "Two-step sign-in is not set up on this site yet.")
        f = config.DATA / "secret.key"  # a developer's own machine makes its own
        if not f.exists():
            f.write_text(secrets.token_urlsafe(48), "utf-8")
        key = f.read_text("utf-8")
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"apex two-step" + key.encode()).digest()))


def seal(text):
    return _box().encrypt(text.encode()).decode()


def unseal(text):
    try:
        return _box().decrypt(text.encode()).decode()
    except InvalidToken as e:
        log.error("A stored secret cannot be read. Was SECRET_KEY changed?")
        raise HTTPException(503, "Two-step sign-in is not working right now.") from e


# ---------------------------------------------------------------- authenticator apps (RFC 6238)
def new_secret():
    return base64.b32encode(secrets.token_bytes(20)).decode()


def totp(secret, step):
    h = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), "sha1").digest()
    o = h[-1] & 15
    return f"{(struct.unpack('>I', h[o:o + 4])[0] & 0x7FFFFFFF) % 10 ** 6:06d}"


def totp_step(secret, code, after):
    """The 30-second step a code belongs to, one step early or late at most. Steps up to `after` are used up."""
    now = int(time.time()) // 30
    return next((s for s in (now, now - 1, now + 1) if s > after and hmac.compare_digest(totp(secret, s), code)), None)


def totp_link(secret, name):
    return f"otpauth://totp/Apex:{quote(name)}?secret={secret}&issuer=Apex"


# ---------------------------------------------------------------- passwords known to criminals
def leaked(password):
    """Look a password up in Have I Been Pwned. Only the first five characters of its hash are sent, which fit hundreds of passwords."""
    h = hashlib.sha1(password.encode()).hexdigest().upper()
    try:
        r = httpx.get("https://api.pwnedpasswords.com/range/" + h[:5], headers={"Add-Padding": "true", "User-Agent": config.USER_AGENT}, timeout=3)
        r.raise_for_status()
    except httpx.HTTPError:
        return False  # never block anyone because the list is down
    return any(t == h[5:] and n.strip() != "0" for t, _, n in (line.partition(":") for line in r.text.splitlines()))


RESERVED = re.compile(r"apex|admin|support|official|moderator|staff|security|helpdesk|formula.?1|^(mod|fia|f1|root|system|help|the model)$", re.I)


def reserved(name):
    """Names a scammer would use to look like the people running the site."""
    return bool(RESERVED.search(name.translate(str.maketrans("013457@", "oieasta"))) or RESERVED.search(name))
