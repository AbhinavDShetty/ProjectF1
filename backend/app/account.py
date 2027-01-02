"""The account page: details, password, two-step sign-in, signed-in devices, a copy of the data, and deletion.

Anything that could lock the owner out or hand the account over asks for the password again, and for the
two-step code if there is one. Being signed in is not enough, since a browser can be left open.
"""
import json
import secrets
import time

import segno
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import BaseModel, Field

from . import auth, config, game, guard

router = APIRouter(prefix="/api/account")
FRESH = 900


class Proof(BaseModel):
    password: str = Field("", max_length=400)
    code: str = Field("", max_length=40)


class Name(BaseModel):
    name: str


class NewPassword(Proof):
    new: str


class NewEmail(Proof):
    email: str


class Confirm(BaseModel):
    ticket: str
    code: str


class Device(BaseModel):
    id: str = ""


class Goodbye(Proof):
    name: str


def me(req):
    u = auth.user(req)
    if not u:
        raise HTTPException(401, "Sign in first.")
    return u


def stored(aid):
    return game.db.run("select password from accounts where id=?", aid)[0][0]


def prove(req, p):
    """The owner is really at the keyboard. An account with only Google must have signed in within the last 15 minutes."""
    u = me(req)
    guard.limit(("prove", u["id"]), 10, 900)
    have = stored(u["id"])
    if have:
        if not auth.matches(p.password[:128], have):
            raise HTTPException(400, "That password is not right.")
    elif time.time() - u["began"] > FRESH:
        raise HTTPException(400, "To be sure it is you, sign out and in again with Google, then try this again.")
    if auth.two_step(u["id"]) and not auth.second_ok(u["id"], p.code):
        raise HTTPException(400, "That two-step code is not right. Wait for a new one in your app and try that.")
    return u


@router.get("")
def details(req: Request):
    u = me(req)
    rows = game.db.run("""select s.id, d.label, d.created, d.seen from sessions s left join devices d on d.session=s.id
                          where s.account=? and s.expires>? order by d.seen desc""", u["id"], int(time.time()))
    return {"name": u["name"], "email": u["email"], "google": u["google"], "since": u["since"], "password": bool(stored(u["id"])),
            "twoStep": bool(auth.two_step(u["id"])), "spares": game.db.run("select count(*) from spares where account=?", u["id"])[0][0],
            "canTwoStep": bool(config.SECRET_KEY or not config.LIVE),
            "devices": [{"id": i[:16], "label": n or "A browser", "since": c, "seen": s, "here": i == u["sid"]} for i, n, c, s in rows],
            "events": [{"at": a, "what": w, "device": d} for a, w, d in game.db.run("select at, what, device from events where account=? order by at desc limit 12", u["id"])]}


@router.post("/name")
def rename(body: Name, req: Request):
    u = me(req)
    guard.limit(("rename", u["id"]), 5, 86400, "You have changed your username five times today. Try again tomorrow.")
    name = auth.check_name(body.name)
    try:
        game.db.run("update accounts set name=?, name_key=? where id=?", name, name.lower(), u["id"])
    except Exception as e:
        if "unique" in str(e).lower():
            raise HTTPException(400, "That username is taken. Pick another.") from e
        raise
    return {"ok": True}


@router.post("/password")
def password(body: NewPassword, req: Request, later: BackgroundTasks):
    u = prove(req, body)
    auth.check_password(body.new, u["name"], u["email"].split("@")[0])
    auth.change_password(req, u["id"], body.new, later, but=u["sid"])
    return {"ok": True}


@router.post("/email")
def email(body: NewEmail, req: Request):
    """The new address must prove itself with a code before anything changes."""
    auth.need_mail()
    u, to = prove(req, body), auth.clean_email(body.email)
    if to == u["email"]:
        raise HTTPException(400, "That is already your address.")
    guard.limit(("mail", to), 6, 3600)
    ticket, code = auth.open_ticket("email", to, u["id"])
    auth.deliver_new(to, code, "email")
    return {"ticket": ticket, "console": not auth.mail_ready()}


@router.post("/email/confirm")
def email_confirm(body: Confirm, req: Request, later: BackgroundTasks):
    u = me(req)
    p = auth.redeem(body.ticket, body.code, "email")
    if p["account"] != u["id"]:
        raise HTTPException(400, "That code is for another account.")
    try:
        game.db.run("update accounts set email=? where id=?", p["email"], u["id"])
    except Exception as e:
        if "unique" in str(e).lower():
            raise HTTPException(400, "That address cannot be used.") from e
        raise
    auth.note(req, u["id"], "Email changed")
    auth.tell(later, u["email"], "The email of your Apex account was changed", "Your account now uses a different email address, and this one no longer works for it.")
    return {"ok": True}


# ---------------------------------------------------------------- two-step sign-in
def new_spares(aid):
    codes = ["".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(10)) for _ in range(8)]
    game.db.run("delete from spares where account=?", aid)
    for c in codes:
        game.db.run("insert into spares values (?,?)", aid, game.digest(aid + c))
    return [c[:5] + "-" + c[5:] for c in codes]


@router.post("/two-step/start")
def two_step_start(body: Proof, req: Request):
    u = prove(req, body)
    if auth.two_step(u["id"]):
        raise HTTPException(400, "Two-step sign-in is already on.")
    secret = guard.new_secret()
    game.db.run("delete from twostep where account=?", u["id"])
    game.db.run("insert into twostep values (?,?,0,0)", u["id"], guard.seal(secret))
    link = guard.totp_link(secret, u["name"])
    return {"secret": secret, "link": link, "qr": ["".join("1" if x else "0" for x in row) for row in segno.make(link, error="m", micro=False).matrix]}


@router.post("/two-step/on")
def two_step_on(body: Proof, req: Request, later: BackgroundTasks):
    """Only switched on once the phone has shown that it makes the right codes."""
    u = me(req)
    guard.limit(("second", u["id"]), 10, 900)
    r = game.db.run("select secret from twostep where account=? and active=0", u["id"])
    step = r and guard.totp_step(guard.unseal(r[0][0]), body.code.replace(" ", ""), 0)
    if not step:
        raise HTTPException(400, "That code is not right. Check that your phone's clock is set automatically, then try the newest code.")
    game.db.run("update twostep set active=1, used=? where account=?", step, u["id"])
    auth.end_all(u["id"], u["sid"])
    auth.note(req, u["id"], "Two-step sign-in turned on")
    auth.tell(later, u["email"], "Two-step sign-in is on", "Your account now asks for a code from your phone when you sign in. Other devices were signed out.")
    return {"spares": new_spares(u["id"])}


@router.post("/two-step/spares")
def two_step_spares(body: Proof, req: Request):
    u = prove(req, body)
    if not auth.two_step(u["id"]):
        raise HTTPException(400, "Two-step sign-in is off.")
    auth.note(req, u["id"], "New spare codes")
    return {"spares": new_spares(u["id"])}


@router.post("/two-step/off")
def two_step_off(body: Proof, req: Request, later: BackgroundTasks):
    u = prove(req, body)
    for t in ("twostep", "spares"):
        game.db.run(f"delete from {t} where account=?", u["id"])
    auth.note(req, u["id"], "Two-step sign-in turned off")
    auth.tell(later, u["email"], "Two-step sign-in was turned off", "Your account no longer asks for a code from your phone.")
    return {"ok": True}


# ---------------------------------------------------------------- devices, data, goodbye
@router.post("/devices/end")
def devices_end(body: Device, req: Request):
    """Sign out one other device, or all of them."""
    u = me(req)
    if not body.id:
        auth.end_all(u["id"], u["sid"])
    for sid, in game.db.run("select id from sessions where account=? and id<>?", u["id"], u["sid"]):
        if body.id and sid.startswith(body.id) and len(body.id) == 16:
            auth.end(sid)
    return {"ok": True}


@router.get("/data")
def data(req: Request):
    """Everything kept about the signed-in person."""
    u = me(req)
    d, pl = details(req), game.linked(u["id"])
    d["daily"] = [{"day": a, "right": bool(b), "pick": c} for a, b, c in game.db.run("select day, correct, pick from daily where account=? order by day", u["id"])]
    d["podiumGame"] = pl and {"name": pl["name"], "picks": [dict(zip(("year", "round", "first", "second", "third", "at"), r)) for r in
                                                           game.db.run("select year, round, p1, p2, p3, at from picks where player=? order by year, round", pl["id"])]}
    return Response(json.dumps(d, indent=2, ensure_ascii=False), media_type="application/json", headers={"Content-Disposition": 'attachment; filename="apex-account.json"'})


@router.post("/delete")
def delete(body: Goodbye, req: Request, res: Response, later: BackgroundTasks):
    u = prove(req, body)
    if body.name.strip().lower() != u["name"].lower():
        raise HTTPException(400, "Type your username exactly to confirm.")
    auth.end_all(u["id"])
    if pl := game.linked(u["id"]):
        game.db.run("delete from picks where player=?", pl["id"])
        game.db.run("delete from players where id=?", pl["id"])
    for t in ("links", "daily", "twostep", "spares", "events", "pending"):
        game.db.run(f"delete from {t} where account=?", u["id"])
    game.db.run("delete from accounts where id=?", u["id"])
    auth.tell(later, u["email"], "Your Apex account was deleted", "Your account and everything in it is gone.")
    res.delete_cookie(auth.cookie(req), path="/", secure=guard.secure(req), httponly=True)
    return {"ok": True}
