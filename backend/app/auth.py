"""Accounts: username or email with a password, or Google. An account only exists once its email is proven.

A sign-up waits in `pending` until the emailed code comes back. The browser gets a random ticket for it, so
nobody else can finish, or swap the password of, a sign-up they did not start. Only digests of session
tokens, tickets and codes are stored, and passwords go through scrypt. People who turn on two-step sign-in
also need a code from their phone, however they signed in. What changes an account lives in account.py.
"""
import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import smtplib
import threading
import time
from email.message import EmailMessage
from urllib.parse import quote, urlencode

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from . import config, game, guard
from .guard import _hits, limit, secure, who  # noqa: F401

log = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/api/auth")
COOKIE, G_COOKIE, S_COOKIE = "apex_session", "apex_google", "apex_second"
LONG, SHORT = 180 * 86400, 86400  # remembered, and not
CODE_LIFE, TRIES, SENDS, WAIT = 600, 5, 4, 30

game.SCHEMA += [
    "create table if not exists accounts (id text primary key, name text not null, name_key text not null unique, email text not null unique, password text, google text unique, created text not null)",
    "create table if not exists sessions (id text primary key, account text not null, remember integer not null, expires bigint not null)",
    "create table if not exists pending (id text primary key, kind text not null, email text not null, account text, name text, password text, code text not null, expires bigint not null, tries integer not null, sends integer not null, sent bigint not null)",
    "create table if not exists daily (account text not null, day integer not null, pick text not null, correct integer not null, primary key (account, day))",
    "create table if not exists devices (session text primary key, label text not null, created bigint not null, seen bigint not null)",
    "create table if not exists twostep (account text primary key, secret text not null, active integer not null, used bigint not null)",
    "create table if not exists spares (account text not null, code text not null, primary key (account, code))",
    "create table if not exists events (account text not null, at bigint not null, what text not null, device text not null)",
]

# ---------------------------------------------------------------- passwords, names
_busy = threading.BoundedSemaphore(4)  # each check takes 16 MB, and a small server has little


def scramble(password, salt=None, p=5):
    salt = salt or secrets.token_bytes(16)
    with _busy:
        h = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=p).hex()
    return f"{salt.hex()}${h}" + (f"${p}" if p > 1 else "")


_DUMMY = scramble("nobody has this one")


def matches(password, stored):
    """Takes as long for an account that does not exist as for one that does."""
    salt, _, *p = (stored or _DUMMY).split("$")
    ok = hmac.compare_digest(scramble(password, bytes.fromhex(salt), int(p[0]) if p else 1), stored or _DUMMY)
    return ok and bool(stored)


def check_password(p, *about):
    if not 10 <= len(p) <= 128:
        raise HTTPException(400, "Use a password of 10 to 128 characters. A few random words work well.")
    if len(set(p.lower())) < 5 or any(x and len(x) > 2 and x.lower() in p.lower() for x in about):
        raise HTTPException(400, "That password is too easy to guess. Leave out your name and email, and mix it up more.")
    if guard.leaked(p):
        raise HTTPException(400, "That password has appeared in a data leak, so criminals will try it. Choose a different one.")


def check_name(name):
    name = name.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.\-]{3,20}", name):
        raise HTTPException(400, "Use 3 to 20 letters, numbers, dots, dashes or underscores for your username.")
    if guard.reserved(name):
        raise HTTPException(400, "That username could be mistaken for the people who run this site. Pick another.")
    return name


def clean_email(e):
    e = e.strip().lower()
    if len(e) > 254 or not re.fullmatch(r"[^@\s<>,;:\"]+@[^@\s<>,;:\"]+\.[^@\s<>,;:\".]{2,}", e):
        raise HTTPException(400, "That does not look like an email address.")
    return e


def find(login):
    login = login.strip().lower()
    r = game.db.run(f"select id, name, email, password, google from accounts where {'email' if '@' in login else 'name_key'}=?", login)
    return dict(zip(("id", "name", "email", "password", "google"), r[0])) if r else None


def add_account(name, email, password=None, google=None):
    aid = secrets.token_hex(8)
    try:
        game.db.run("insert into accounts values (?,?,?,?,?,?,?)", aid, name, name.lower(), email, password, google, game.now())
    except Exception as e:
        if "unique" in str(e).lower():
            return None
        raise
    return aid


# ---------------------------------------------------------------- sessions
def cookie(req, name=COOKIE):
    """Over https the name starts with __Host-, which browsers only accept from this exact site."""
    return "__Host-" + name if secure(req) else name


def set_cookie(req, res, token, remember):
    """A remembered sign-in outlives the browser; the other kind ends with it."""
    res.set_cookie(cookie(req), token, max_age=LONG if remember else None, httponly=True, samesite="lax", secure=secure(req), path="/")


def start(req, res, aid, remember, later=None):
    """Sign this browser in. A kind of device the account has not used before is reported by email."""
    token, now, label = secrets.token_urlsafe(32), int(time.time()), guard.device(req)
    if old := req.cookies.get(cookie(req)):
        end(game.digest(old))
    game.db.run("delete from devices where session in (select id from sessions where expires<?)", now)
    game.db.run("delete from sessions where expires<?", now)
    game.db.run("insert into sessions values (?,?,?,?)", game.digest(token), aid, int(remember), now + (LONG if remember else SHORT))
    game.db.run("insert into devices values (?,?,?,?)", game.digest(token), label, now, now)
    known = {d for d, in game.db.run("select distinct device from events where account=? and what='Signed in'", aid)}
    note(req, aid, "Signed in")
    if known and label not in known:
        tell(later, email_of(aid), "New sign-in to your Apex account", f"Your account was just used to sign in from {label}.")
    set_cookie(req, res, token, remember)


def end(sid):
    game.db.run("delete from sessions where id=?", sid)
    game.db.run("delete from devices where session=?", sid)


def end_all(aid, but=""):
    for sid, in game.db.run("select id from sessions where account=? and id<>?", aid, but):
        end(sid)


def note(req, aid, what):
    """The account's own history of what matters for safety, kept for 90 days."""
    now = int(time.time())
    game.db.run("delete from events where at<?", now - 90 * 86400)
    game.db.run("insert into events values (?,?,?,?)", aid, now, what, guard.device(req))


def email_of(aid):
    r = game.db.run("select email from accounts where id=?", aid)
    return r[0][0] if r else ""


def user(req, res=None):
    """The signed-in account, or None. With `res`, sessions in use keep being extended."""
    token = req.cookies.get(cookie(req))
    if not token:
        return None
    now, sid = int(time.time()), game.digest(token)
    r = game.db.run("""select a.id, a.name, a.email, a.google, a.created, s.remember, s.expires, d.seen, d.created from sessions s
                       join accounts a on a.id=s.account left join devices d on d.session=s.id where s.id=? and s.expires>?""", sid, now)
    if not r:
        return None
    aid, name, email, google, created, remember, expires, seen, began = r[0]
    life = LONG if remember else SHORT
    if res is not None and expires - now < life * 0.9:
        game.db.run("update sessions set expires=? where id=?", now + life, sid)
        set_cookie(req, res, token, remember)
    if seen and now - seen > 3600:
        game.db.run("update devices set seen=? where session=?", now, sid)
    return {"id": aid, "name": name, "email": email, "google": bool(google), "since": created[:10], "sid": sid, "began": began or 0}


# ---------------------------------------------------------------- the second step
def two_step(aid):
    """(secret, last used step) of an account with two-step sign-in, else None."""
    r = game.db.run("select secret, used from twostep where account=? and active=1", aid)
    return (guard.unseal(r[0][0]), r[0][1]) if r else None


def second_ok(aid, code):
    """Check a code from the phone, or a spare one. Each works once."""
    limit(("second", aid), 10, 900)
    secret, used = two_step(aid)
    code = re.sub(r"[\s\-]", "", code or "").lower()
    if re.fullmatch(r"\d{6}", code):
        step = guard.totp_step(secret, code, used)
        return bool(step and game.db.run("update twostep set used=? where account=? and used<? returning account", step, aid, step))
    return bool(game.db.run("delete from spares where account=? and code=? returning account", aid, game.digest(aid + code)))


def enter(req, res, aid, remember, later=None):
    """The first step is proven. Sign in, or ask for the second."""
    if not two_step(aid):
        start(req, res, aid, remember, later)
        return {"ok": True}
    ticket, _ = open_ticket("second", "", aid, name=str(int(remember)))
    res.set_cookie(cookie(req, S_COOKIE), ticket, max_age=CODE_LIFE, httponly=True, samesite="lax", secure=secure(req), path="/")
    return {"second": True}


# ---------------------------------------------------------------- codes by email
def mail_ready():
    return bool(config.BREVO_API_KEY or config.SMTP_HOST)


def send_mail(to, subject, text):
    if config.BREVO_API_KEY:
        r = httpx.post("https://api.brevo.com/v3/smtp/email", headers={"api-key": config.BREVO_API_KEY}, timeout=15,
                       json={"sender": {"name": "Apex", "email": config.MAIL_FROM}, "to": [{"email": to}], "subject": subject, "textContent": text})
        r.raise_for_status()
        return
    m = EmailMessage()
    m["From"], m["To"], m["Subject"] = f"Apex <{config.MAIL_FROM}>", to, subject
    m.set_content(text)
    ssl = config.SMTP_PORT == 465
    with (smtplib.SMTP_SSL if ssl else smtplib.SMTP)(config.SMTP_HOST, config.SMTP_PORT, timeout=15) as s:
        if not ssl:
            s.starttls()
        if config.SMTP_USER:
            s.login(config.SMTP_USER, config.SMTP_PASSWORD)
        s.send_message(m)


def tell(later, to, subject, what):
    """A safety notice. It never holds a link, so that a fake one with a link stands out."""
    text = f"{what}\n\nIf this was you, there is nothing to do.\n\nIf it was not, open Apex yourself, reset your password, and sign out the devices you do not know on your account page.\n\n{NEVER}\n"
    if not to:
        return
    if later is None:
        mail_quietly(to, subject, text)
    else:
        later.add_task(mail_quietly, to, subject, text)


def mail_quietly(to, subject, text):
    try:
        if mail_ready():
            send_mail(to, subject, text)
        else:
            log.info("No email service is set up. To %s: %s", to, subject)
    except Exception as e:
        log.warning("email not sent: %r", e)


NEVER = "Apex never asks for your password or a code by email, chat or phone, and our emails never contain links."


def post_code(email, code, kind):
    if not mail_ready():
        # Only ever reached on a developer's own machine: see need_mail.
        log.warning("No email service is set up. Code for %s: %s", email, code)
        return
    what = {"signup": "finish creating your Apex account", "email": "use this address for your Apex account"}.get(kind, "set a new Apex password")
    send_mail(email, f"{code} is your Apex code", f"Your code to {what}:\n\n{code}\n\nIt works for 10 minutes. Do not share it with anyone: whoever has it can get into your account. If you did not ask for it, ignore this email.\n\n{NEVER}\n")


def need_mail():
    if not mail_ready() and config.LIVE:
        raise HTTPException(503, "Email is not set up on this site yet, so codes cannot be sent.")


def open_ticket(kind, email, account=None, name=None, password=None):
    ticket, code, now = secrets.token_urlsafe(24), f"{secrets.randbelow(10 ** 6):06d}", int(time.time())
    game.db.run("delete from pending where expires<?", now - 3600)
    game.db.run("insert into pending values (?,?,?,?,?,?,?,?,?,?,?)", game.digest(ticket), kind, email, account, name, password,
                game.digest(ticket + code), now + CODE_LIFE, 0, 1, now)
    return ticket, code


def spend(ticket, kind):
    """Use up one try of a ticket and return its row."""
    r = game.db.run("update pending set tries=tries+1 where id=? and kind=? and tries<? and expires>? returning code, email, account, name, password, tries",
                    game.digest(ticket), kind, TRIES, int(time.time()))
    return dict(zip(("code", "email", "account", "name", "password", "tries"), r[0])) if r else None


def redeem(ticket, code, kind):
    """Swap a ticket and its code for the waiting row. Each wrong code uses up a try, and a code works once."""
    p = spend(ticket, kind)
    if not p:
        raise HTTPException(400, "That code has expired or was tried too often. Ask for a new one.")
    if not hmac.compare_digest(p["code"], game.digest(ticket + re.sub(r"\s", "", code))):
        raise HTTPException(400, "That code is not right. Check the newest email from us.")
    if not game.db.run("delete from pending where id=? returning id", game.digest(ticket)):
        raise HTTPException(400, "That code was already used.")
    return p


def deliver_new(email, code, kind):
    """Send a code to an address that wants to join. If it already has an account, its owner hears so and the visitor learns nothing."""
    limit("all mail", 150, 3600, "We are sending too many emails right now. Try again in an hour.")
    if find(email):
        tell(None, email, "You already have an Apex account", "Someone tried to use this address for a new Apex account, but it already has one. If you forgot your password, choose \"Forgot password?\" on the sign-in page.")
        if not mail_ready():
            log.warning("%s already has an account, so no code was sent", email)
    else:
        deliver(email, code, kind)


def deliver(email, code, kind):
    try:
        post_code(email, code, kind)
    except Exception as e:
        log.warning("email not sent: %r", e)
        raise HTTPException(502, "The email could not be sent. Check the address, or try again in a minute.") from e


def quietly(email, code, kind):
    try:
        post_code(email, code, kind)
    except Exception as e:
        log.warning("email not sent: %r", e)


# ---------------------------------------------------------------- routes
class SignUp(BaseModel):
    name: str
    email: str
    password: str


class Code(BaseModel):
    ticket: str
    code: str
    remember: bool = True


class SignIn(BaseModel):
    login: str
    password: str
    remember: bool = True


class Ticket(BaseModel):
    ticket: str


class Forgot(BaseModel):
    login: str


class Reset(Code):
    password: str


@router.post("/signup")
def signup(body: SignUp, req: Request):
    need_mail()
    limit(("signup", who(req)), 10, 3600)
    name, email = check_name(body.name), clean_email(body.email)
    check_password(body.password, name, email.split("@")[0])
    if find(name):
        raise HTTPException(400, "That username is taken. Pick another.")
    limit(("mail", email), 6, 3600)
    ticket, code = open_ticket("signup", email, name=name, password=scramble(body.password))
    deliver_new(email, code, "signup")
    return {"ticket": ticket, "email": email, "console": not mail_ready()}


@router.post("/verify")
def verify(body: Code, req: Request, res: Response):
    limit(("verify", who(req)), 40, 3600)
    p = redeem(body.ticket, body.code, "signup")
    aid = add_account(p["name"], p["email"], p["password"])
    if not aid:
        raise HTTPException(400, "Someone took that username or email a moment ago. Start again with another.")
    start(req, res, aid, body.remember)
    return {"ok": True}


@router.post("/resend")
def resend(body: Ticket, req: Request):
    need_mail()
    limit(("resend", who(req)), 20, 3600)
    now, code = int(time.time()), f"{secrets.randbelow(10 ** 6):06d}"
    r = game.db.run("update pending set code=?, expires=?, tries=0, sends=sends+1, sent=? where id=? and sends<? and sent<=? returning email, kind, account",
                    game.digest(body.ticket + code), now + CODE_LIFE, now, game.digest(body.ticket), SENDS, now - WAIT)
    if not r:
        raise HTTPException(429, f"Wait {WAIT} seconds between codes. After {SENDS} codes, start again.")
    email, kind, account = r[0]
    if kind in ("signup", "email"):
        deliver_new(email, code, kind)
    elif account:
        quietly(email, code, kind)
    return {"ok": True}


@router.post("/login")
def login(body: SignIn, req: Request, res: Response, later: BackgroundTasks):
    key = body.login.strip().lower()[:254]
    limit(("login", who(req)), 40, 900)
    limit(("login", who(req), key), 10, 900)
    limit(("login", key), 60, 900)
    a = find(key)
    if not matches(body.password[:128], a and a["password"]):
        raise HTTPException(401, "That username, email or password is not right.")
    if a["password"].count("$") == 1:  # from before passwords were made harder to crack
        game.db.run("update accounts set password=? where id=?", scramble(body.password), a["id"])
    return enter(req, res, a["id"], body.remember, later)


class Second(BaseModel):
    code: str


@router.post("/second")
def second(body: Second, req: Request, res: Response, later: BackgroundTasks):
    """The code from the phone, after the password or Google."""
    limit(("verify", who(req)), 40, 3600)
    ticket = req.cookies.get(cookie(req, S_COOKIE), "")
    p = spend(ticket, "second")
    if not p:
        raise HTTPException(410, "That took too long or too many tries. Sign in again.")
    if not second_ok(p["account"], body.code):
        if p["tries"] == TRIES:
            note(req, p["account"], "Wrong two-step codes")
            # Sent at once: work put off for later is dropped when a request ends in an error.
            tell(None, email_of(p["account"]), "Someone is trying to get into your Apex account", "Someone got past the first step of signing in, then entered five wrong two-step codes. Your account is still safe, but they may know your password.")
        raise HTTPException(400, "That code is not right. Wait for a new one in your app and try that.")
    game.db.run("delete from pending where id=?", game.digest(ticket))
    res.delete_cookie(cookie(req, S_COOKIE), path="/", secure=secure(req), httponly=True)
    start(req, res, p["account"], p["name"] == "1", later)
    return {"ok": True}


@router.post("/forgot")
def forgot(body: Forgot, req: Request, later: BackgroundTasks):
    """Answers the same whether or not the account exists."""
    need_mail()
    limit(("forgot", who(req)), 10, 3600)
    limit(("mail", body.login.strip().lower()[:254]), 5, 3600)
    a = find(body.login)
    ticket, code = open_ticket("reset", a["email"] if a else "", a and a["id"])
    if a:
        later.add_task(quietly, a["email"], code, "reset")
    return {"ticket": ticket, "console": not mail_ready()}


@router.post("/reset")
def reset(body: Reset, req: Request, res: Response, later: BackgroundTasks):
    limit(("verify", who(req)), 40, 3600)
    check_password(body.password)
    p = redeem(body.ticket, body.code, "reset")
    if not p["account"]:
        raise HTTPException(400, "That code is not right. Check the newest email from us.")
    change_password(req, p["account"], body.password, later)
    return enter(req, res, p["account"], body.remember, later)


def change_password(req, aid, password, later, but=""):
    """Everything opened with the old password closes: other devices, and codes still on their way."""
    game.db.run("update accounts set password=? where id=?", scramble(password), aid)
    game.db.run("delete from pending where account=?", aid)
    end_all(aid, but)
    note(req, aid, "Password changed")
    tell(later, email_of(aid), "Your Apex password was changed", "The password of your account was just changed, and every other device was signed out.")


@router.post("/logout")
def logout(req: Request, res: Response):
    if token := req.cookies.get(cookie(req)):
        end(game.digest(token))
    res.delete_cookie(cookie(req), path="/", secure=secure(req), httponly=True)
    return {"ok": True}


# ---------------------------------------------------------------- Google
def site(req):
    """Where visitors see the site. Without SITE_URL, only this computer's own addresses are trusted."""
    if config.SITE_URL:
        return config.SITE_URL
    host = req.headers.get("x-forwarded-host") or ""
    return "http://" + (host if re.fullmatch(r"(localhost|127\.0\.0\.1):\d{2,5}", host) else "127.0.0.1:3000")


def google_ready():
    return bool(config.GOOGLE_CLIENT_ID and config.GOOGLE_CLIENT_SECRET)


def inside(path):
    """Only ever send people on to a page of this site."""
    return path if re.fullmatch(r"/(?![/\\])[\w\-./?=&%]*", path or "") else "/"


def b64(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


@router.get("/google")
def google(req: Request, remember: bool = True, next: str = "/"):
    if not google_ready():
        raise HTTPException(503, "Google sign-in is not set up on this site yet.")
    state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
    res = RedirectResponse("https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
        "client_id": config.GOOGLE_CLIENT_ID, "redirect_uri": site(req) + "/api/auth/google/callback", "response_type": "code",
        "scope": "openid email profile", "state": state, "nonce": nonce, "prompt": "select_account",
        "code_challenge": b64(hashlib.sha256(verifier.encode()).digest()), "code_challenge_method": "S256"}), 302)
    kept = b64(json.dumps([state, nonce, verifier, remember, inside(next)]).encode())
    res.set_cookie(G_COOKIE, kept, max_age=600, httponly=True, samesite="lax", secure=secure(req), path="/api/auth")
    return res


def google_identity(code, verifier, redirect):
    """The signed-in person, straight from Google over TLS, so the token needs no separate signature check."""
    r = httpx.post("https://oauth2.googleapis.com/token", timeout=15, data={
        "code": code, "client_id": config.GOOGLE_CLIENT_ID, "client_secret": config.GOOGLE_CLIENT_SECRET,
        "redirect_uri": redirect, "grant_type": "authorization_code", "code_verifier": verifier})
    r.raise_for_status()
    part = r.json()["id_token"].split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def google_account(me, later=None):
    """Find or make the account for a Google identity. Every stored email is proven, so a match is the same person."""
    r = game.db.run("select id from accounts where google=?", me["sub"])
    if r:
        return r[0][0]
    email = me["email"].lower()
    if a := find(email):
        game.db.run("update accounts set google=? where id=?", me["sub"], a["id"])
        tell(later, email, "Google sign-in was added to your Apex account", "Your account can now also be opened with the Google account of this address.")
        return a["id"]
    base = re.sub(r"[^A-Za-z0-9_.\-]", "", me.get("given_name") or me.get("name") or "")[:14]
    base = base if len(base) >= 3 and not guard.reserved(base) else "driver"
    for name in [base] + [f"{base}{secrets.randbelow(9000) + 1000}" for _ in range(8)]:
        if aid := add_account(name, email, google=me["sub"]):
            return aid
    raise ValueError("no free username")


@router.get("/google/callback")
def google_back(req: Request, later: BackgroundTasks, code: str = "", state: str = ""):
    limit(("google", who(req)), 30, 900)
    try:
        kept = req.cookies.get(G_COOKIE, "")
        want, nonce, verifier, remember, onward = json.loads(base64.urlsafe_b64decode(kept + "=" * (-len(kept) % 4)))
        if not code or not hmac.compare_digest(want, state):
            raise ValueError("state does not match")
        me = google_identity(code, verifier, site(req) + "/api/auth/google/callback")
        if me["aud"] != config.GOOGLE_CLIENT_ID or me["iss"] not in ("https://accounts.google.com", "accounts.google.com") \
                or me["nonce"] != nonce or me["exp"] < time.time() or me.get("email_verified") is not True:
            raise ValueError("identity not accepted")
        aid = google_account(me, later)
        res = RedirectResponse(inside(onward), 302, background=later)
        if "second" in enter(req, res, aid, remember, later):
            res.headers["location"] = "/login?second=1&next=" + quote(inside(onward))
    except Exception as e:
        log.warning("Google sign-in failed: %r", e)
        res = RedirectResponse("/login?error=" + quote("google"), 302)
    res.delete_cookie(G_COOKIE, path="/api/auth")
    return res
