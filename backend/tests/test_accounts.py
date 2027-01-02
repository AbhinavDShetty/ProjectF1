"""Accounts, emailed codes, Google sign-in, the daily question and streaks. No email or Google call leaves the machine."""
import time
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from app import auth, config, daily, game, guard, main

TODAY = int(time.time() // 86400)
ANA = {"name": "ana.f1", "email": "Ana@Example.com", "password": "box box lap 44"}


@pytest.fixture
def box(tmp_path, monkeypatch):
    """Codes that would have been emailed: [(address, code, kind)]."""
    monkeypatch.setattr(game, "DATA", tmp_path)
    monkeypatch.setattr(game, "db", game.DB())
    monkeypatch.setattr(game.db, "pg", False)
    guard._hits.clear()
    guard._box.cache_clear()
    monkeypatch.setattr(config, "SECRET_KEY", "test")
    monkeypatch.setattr(guard, "leaked", lambda p: p == "password123")
    sent = []
    monkeypatch.setattr(auth, "post_code", lambda *a: sent.append(a))
    monkeypatch.setattr(auth, "mail_ready", lambda: True)
    monkeypatch.setattr(auth, "send_mail", lambda to, subject, text: sent.append((to, subject, "notice")))
    return sent


@pytest.fixture
def api(box):
    return TestClient(main.app)


def join(api, box, who=ANA, **more):
    t = api.post("/api/auth/signup", json=who).json()["ticket"]
    return api.post("/api/auth/verify", json={"ticket": t, "code": box[-1][1], **more})


def me(api):
    return api.get(f"/api/me?day={TODAY}").json()


def test_account_needs_the_code(api, box):
    t = api.post("/api/auth/signup", json=ANA).json()["ticket"]
    assert box[0][0] == "ana@example.com" and not game.db.run("select * from accounts")
    wrong = f"{(int(box[0][1]) + 1) % 10 ** 6:06d}"
    assert api.post("/api/auth/verify", json={"ticket": t, "code": wrong}).status_code == 400
    assert api.post("/api/auth/verify", json={"ticket": "other", "code": box[0][1]}).status_code == 400
    assert me(api)["user"] is None
    assert api.post("/api/auth/verify", json={"ticket": t, "code": box[0][1]}).status_code == 200
    assert me(api)["user"]["name"] == "ana.f1"
    assert api.post("/api/auth/verify", json={"ticket": t, "code": box[0][1]}).status_code == 400  # once only
    assert "box box lap" not in str(game.db.run("select * from accounts"))


def test_code_locks_after_five_tries(api, box):
    t = api.post("/api/auth/signup", json=ANA).json()["ticket"]
    wrong = f"{(int(box[0][1]) + 1) % 10 ** 6:06d}"
    for _ in range(auth.TRIES):
        api.post("/api/auth/verify", json={"ticket": t, "code": wrong})
    assert api.post("/api/auth/verify", json={"ticket": t, "code": box[0][1]}).status_code == 400


def test_code_expires_and_resends(api, box, monkeypatch):
    t = api.post("/api/auth/signup", json=ANA).json()["ticket"]
    assert api.post("/api/auth/resend", json={"ticket": t}).status_code == 429  # too soon
    now = time.time()
    monkeypatch.setattr(auth.time, "time", lambda: now + auth.CODE_LIFE + 5)
    assert api.post("/api/auth/verify", json={"ticket": t, "code": box[0][1]}).status_code == 400
    assert api.post("/api/auth/resend", json={"ticket": t}).status_code == 200
    assert api.post("/api/auth/verify", json={"ticket": t, "code": box[1][1]}).status_code == 200


def test_remember_me_sets_a_lasting_cookie(api, box):
    assert "Max-Age=15552000" in join(api, box).headers["set-cookie"]
    for login in ("ANA.F1", "ana@example.com"):
        r = api.post("/api/auth/login", json={"login": login, "password": ANA["password"], "remember": True})
        assert "Max-Age=15552000" in r.headers["set-cookie"] and "HttpOnly" in r.headers["set-cookie"]
    r = api.post("/api/auth/login", json={"login": "ana.f1", "password": ANA["password"], "remember": False})
    assert "Max-Age" not in r.headers["set-cookie"]
    assert "Secure" in api.post("/api/auth/login", headers={"x-forwarded-proto": "https"}, json={"login": "ana.f1", "password": ANA["password"]}).headers["set-cookie"]


def test_sign_in_and_out(api, box):
    join(api, box)
    old = api.cookies[auth.COOKIE]
    assert api.post("/api/auth/logout").status_code == 200 and me(api)["user"] is None
    api.cookies.set(auth.COOKIE, old)
    assert me(api)["user"] is None  # the server forgot it too
    codes = [api.post("/api/auth/login", json={"login": "ana.f1", "password": "wrong wrong"}).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


@pytest.mark.parametrize("bad", [{"name": "a"}, {"name": "a@b.c"}, {"email": "nope"}, {"email": "a@b.co\nBcc: x@y.zz"}, {"password": "box lap 4"}])
def test_bad_signups(api, box, bad):
    assert api.post("/api/auth/signup", json={**ANA, **bad}).status_code == 400 and not box


def test_taken_names(api, box):
    join(api, box)
    assert "username" in api.post("/api/auth/signup", json={**ANA, "email": "b@example.com", "name": "ANA.F1"}).json()["detail"]


def test_signup_does_not_reveal_who_has_an_account(api, box):
    join(api, box)
    box.clear()
    guard._hits.clear()
    a = api.post("/api/auth/signup", json={**ANA, "name": "other"})
    b = api.post("/api/auth/signup", json={**ANA, "name": "other", "email": "new@example.com"})
    assert a.status_code == b.status_code == 200 and set(a.json()) == set(b.json())
    assert box[0][0] == "ana@example.com" and box[0][2] == "notice" and box[1][2] == "signup"  # only its owner is told
    assert api.post("/api/auth/verify", json={"ticket": a.json()["ticket"], "code": "000000"}).json() == api.post("/api/auth/verify", json={"ticket": b.json()["ticket"], "code": "x"}).json()


def test_reset_password(api, box):
    join(api, box)
    other = TestClient(main.app, cookies=dict(api.cookies))
    t = api.post("/api/auth/forgot", json={"login": "ana.f1"}).json()["ticket"]
    assert box[-1][2] == "reset"
    assert api.post("/api/auth/reset", json={"ticket": t, "code": box[-1][1], "password": "a new one 1"}).status_code == 200
    assert me(api)["user"] and me(other)["user"] is None
    n = len(box)
    r = api.post("/api/auth/forgot", json={"login": "nobody"})
    assert r.status_code == 200 and set(r.json()) == {"ticket", "console"} and len(box) == n


def google(api, monkeypatch, claims, state=None, onward="/streak"):
    monkeypatch.setattr(config, "GOOGLE_CLIENT_ID", "id")
    monkeypatch.setattr(config, "GOOGLE_CLIENT_SECRET", "secret")
    r = api.get("/api/auth/google", params={"next": onward}, follow_redirects=False)
    q = {k: v[0] for k, v in parse_qs(urlparse(r.headers["location"]).query).items()}
    base = {"aud": "id", "iss": "https://accounts.google.com", "nonce": q["nonce"], "exp": time.time() + 60, "email_verified": True}
    monkeypatch.setattr(auth, "google_identity", lambda *a: {**base, **claims})
    return api.get("/api/auth/google/callback", params={"code": "c", "state": state or q["state"]}, follow_redirects=False).headers["location"]


def test_google_makes_and_links_accounts(api, box, monkeypatch):
    bo = {"sub": "1", "email": "bo@example.com", "given_name": "Bo Übel"}
    assert google(api, monkeypatch, bo) == "/streak" and me(api)["user"]["google"]
    assert google(api, monkeypatch, bo, onward="//evil.example") == "/"
    assert len(game.db.run("select * from accounts")) == 1
    api.cookies.clear()
    join(api, box)
    google(api, monkeypatch, {"sub": "2", "email": "ana@example.com"})
    assert me(api)["user"]["name"] == "ana.f1" and len(game.db.run("select * from accounts")) == 2


@pytest.mark.parametrize("bad", [{"email_verified": False}, {"aud": "x"}, {"nonce": "x"}, {"exp": 1}, {"iss": "x"}])
def test_google_refuses(api, monkeypatch, bad):
    assert "error" in google(api, monkeypatch, {"sub": "1", "email": "bo@example.com", **bad})
    assert me(api)["user"] is None


def test_google_state(api, monkeypatch):
    assert "error" in google(api, monkeypatch, {"sub": "1", "email": "bo@example.com"}, state="forged")


def test_daily_counts_once(api, box):
    join(api, box)
    d = api.get(f"/api/daily?day={TODAY}").json()
    assert len({o["id"] for o in d["options"]}) == 4 and d["answer"] is None
    right = daily.question(TODAY, main.circuit_index().values())[0]["id"]
    wrong = next(o["id"] for o in d["options"] if o["id"] != right)
    r = api.post("/api/daily", json={"day": TODAY, "pick": right}).json()
    assert r["answer"] == right and r["streak"]["current"] == 1
    assert api.post("/api/daily", json={"day": TODAY, "pick": wrong}).json()["streak"]["current"] == 1
    assert api.get(f"/api/daily?day={TODAY}").json()["pick"] == right
    assert api.post("/api/daily", json={"day": TODAY + 3, "pick": right}).status_code == 400


def test_guest_days_move_into_a_new_account(api, box):
    ask = lambda d: daily.question(d, main.circuit_index().values())[0]["id"]
    past = [[d, ask(d)] for d in range(TODAY - 3, TODAY + 1)]
    assert api.post("/api/daily/import", json={"day": TODAY, "past": past}).status_code == 401
    join(api, box)
    assert api.post("/api/daily/import", json={"day": TODAY, "past": past[1:]}).json()["current"] == 3
    assert api.post("/api/daily/import", json={"day": TODAY, "past": past}).json()["current"] == 3  # no back-filling later


def test_streak_rules():
    s = lambda days, today: daily.streak(list(days.items()), today)
    assert s({1: 1, 2: 1, 3: 1}, 3)["current"] == 3
    assert s({1: 1, 2: 1, 3: 1}, 4)["current"] == 3  # still alive, today not answered yet
    assert s({1: 1, 2: 1, 3: 1}, 5)["current"] == 0  # missed a day
    assert s({1: 1, 2: 1, 3: 0}, 3) | {"days": 0} == {"current": 0, "best": 2, "right": 2, "played": 3, "days": 0}


# ---------------------------------------------------------------- safety
def code_for(secret, ahead=0):
    return guard.totp(secret, int(time.time()) // 30 + ahead)


def two_step(api):
    secret = api.post("/api/account/two-step/start", json={"password": ANA["password"]}).json()["secret"]
    return secret, api.post("/api/account/two-step/on", json={"code": code_for(secret, -1)}).json()["spares"]


def login(api, **more):
    return api.post("/api/auth/login", json={"login": "ana.f1", "password": ANA["password"], **more})


def test_authenticator_codes_match_the_standard():
    import base64
    secret = base64.b32encode(b"12345678901234567890").decode()
    assert [guard.totp(secret, t // 30) for t in (59, 1111111109, 20000000000)] == ["287082", "081804", "353130"]


def test_two_step_sign_in(api, box):
    join(api, box)
    secret, spares = two_step(api)
    assert len(spares) == 8 and secret not in str(game.db.run("select * from twostep"))
    new = TestClient(main.app)
    assert login(new).json() == {"second": True} and me(new)["user"] is None
    assert new.post("/api/auth/second", json={"code": "000000"}).status_code == 400
    code = code_for(secret)
    assert new.post("/api/auth/second", json={"code": code}).status_code == 200 and me(new)["user"]
    third = TestClient(main.app)
    login(third)
    assert third.post("/api/auth/second", json={"code": code}).status_code == 400  # a code works once
    assert third.post("/api/auth/second", json={"code": spares[0].upper()}).status_code == 200
    login(third)
    assert third.post("/api/auth/second", json={"code": spares[0]}).status_code == 400
    assert TestClient(main.app).post("/api/auth/second", json={"code": spares[1]}).status_code == 410


def test_two_step_locks_and_warns(api, box):
    join(api, box)
    two_step(api)
    new = TestClient(main.app)
    login(new)
    box.clear()
    got = [new.post("/api/auth/second", json={"code": "000000"}).status_code for _ in range(6)]
    assert got == [400] * 5 + [410] and "trying to get into" in box[0][1]


def test_two_step_also_guards_google_and_reset(api, box, monkeypatch):
    join(api, box)
    two_step(api)
    other = TestClient(main.app)
    assert google(other, monkeypatch, {"sub": "2", "email": "ana@example.com"}).startswith("/login?second=1") and me(other)["user"] is None
    t = other.post("/api/auth/forgot", json={"login": "ana.f1"}).json()["ticket"]
    code = next(c for _, c, k in reversed(box) if k == "reset")
    assert other.post("/api/auth/reset", json={"ticket": t, "code": code, "password": "a new one 1"}).json() == {"second": True}
    assert me(other)["user"] is None


def test_changes_need_the_password(api, box):
    join(api, box)
    for path, body in (("password", {"new": "a new one 1"}), ("email", {"email": "b@example.com"}), ("two-step/start", {}), ("delete", {"name": "ana.f1"})):
        assert api.post("/api/account/" + path, json={**body, "password": "wrong wrong"}).status_code == 400
        assert TestClient(main.app).post("/api/account/" + path, json={**body, "password": ANA["password"]}).status_code == 401


def test_password_change_signs_out_others(api, box):
    join(api, box)
    other = TestClient(main.app)
    login(other)
    assert api.post("/api/account/password", json={"password": ANA["password"], "new": "a new one 1"}).status_code == 200
    assert me(api)["user"] and me(other)["user"] is None and "password was changed" in box[-1][1]


def test_email_change(api, box):
    join(api, box)
    t = api.post("/api/account/email", json={"email": "new@example.com", "password": ANA["password"]}).json()["ticket"]
    assert box[-1][0] == "new@example.com" and me(api)["user"]["email"] == "ana@example.com"
    assert api.post("/api/account/email/confirm", json={"ticket": t, "code": box[-1][1]}).status_code == 200
    assert me(api)["user"]["email"] == "new@example.com" and box[-1][0] == "ana@example.com"  # the old address hears of it


def test_devices(api, box):
    join(api, box)
    other = TestClient(main.app, headers={"user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537"})
    login(other)
    assert "New sign-in" in box[-1][1]
    d = api.get("/api/account").json()["devices"]
    assert len(d) == 2 and [x["label"] for x in d if not x["here"]] == ["Chrome on Windows"]
    api.post("/api/account/devices/end", json={"id": next(x["id"] for x in d if not x["here"])})
    assert me(other)["user"] is None and me(api)["user"]


def test_data_and_delete(api, box):
    join(api, box)
    assert api.get("/api/account/data").json()["email"] == "ana@example.com"
    assert api.post("/api/account/delete", json={"name": "ana.f1", "password": ANA["password"]}).status_code == 200
    assert me(api)["user"] is None
    assert not any(game.db.run(f"select * from {t}") for t in ("accounts", "sessions", "devices", "events", "daily", "pending", "twostep", "spares", "links"))


@pytest.mark.parametrize("bad", [{"name": "apex_support"}, {"name": "Adm1n"}, {"password": "password123"}, {"password": "aaaaaaaaaaaa"}, {"password": "ana.f1 2026"}])
def test_scam_names_and_weak_passwords(api, box, bad):
    assert api.post("/api/auth/signup", json={**ANA, **bad}).status_code == 400 and not box


def test_old_passwords_are_rehashed(api, box):
    join(api, box)
    game.db.run("update accounts set password=?", auth.scramble(ANA["password"], p=1))
    assert login(api).status_code == 200 and game.db.run("select password from accounts")[0][0].endswith("$5")
    assert login(api).status_code == 200


def test_other_sites_cannot_act_for_you(api, box):
    join(api, box)
    evil = [{"origin": "https://evil.example"}, {"origin": "null"}, {"sec-fetch-site": "cross-site"}]
    assert [api.post("/api/auth/logout", headers=h).status_code for h in evil] == [403] * 3 and me(api)["user"]
    assert api.post("/api/auth/logout", headers={"origin": "http://testserver"}).status_code == 200
    assert api.post("/api/auth/logout", content="x" * 70000).status_code == 413


def test_only_the_site_may_vouch_for_a_visitor(api, box, monkeypatch):
    monkeypatch.setattr(config, "SITE_KEY", "k" * 40)
    monkeypatch.setattr(config, "LIVE", True)
    assert login(api).status_code == 403 and api.get(f"/api/me?day={TODAY}").status_code == 403 and api.get("/api/health").status_code == 200
    ok = {"x-apex-key": "k" * 40}
    got = [api.post("/api/auth/login", headers={**ok, "x-apex-ip": "1.1.1.1", "x-forwarded-for": str(i)}, json={"login": "x", "password": "y"}).status_code for i in range(11)]
    assert got == [401] * 10 + [429]


def test_podium_player_follows_the_account(api, box):
    join(api, box)
    api.post("/api/game/join", json={"name": "Ana"})
    other = TestClient(main.app)
    assert other.get("/api/game").json()["me"] is None
    login(other)
    assert other.get("/api/game").json()["me"]["name"] == "Ana"
