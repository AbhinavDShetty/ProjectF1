"""Podium game: visitors pick a top three for each race and play against the model.

Works without an account: joining returns a secret token which the browser keeps. Signing in links the player
to the account, so it follows its owner to other devices. Data lives in
Postgres when DATABASE_URL is set (needed on hosts that wipe their disk), else SQLite.
"""
import datetime as dt
import hashlib
import re
import secrets
import sqlite3
import time
from collections import defaultdict, deque

from .config import DATA, DATABASE_URL

EXACT, ON_PODIUM, PERFECT = 10, 5, 10
MODEL = "The model"
SCHEMA = [
    "create table if not exists players (id text primary key, token text not null, name text not null, name_key text not null unique, created text not null)",
    "create table if not exists picks (player text not null, year integer not null, round integer not null, p1 text not null, p2 text not null, p3 text not null, at text not null, primary key (player, year, round))",
    "create table if not exists links (account text primary key, player text not null unique)",
]


class DB:
    def __init__(self):
        self.pg = DATABASE_URL.startswith("postgres")
        self.ready = False

    def run(self, sql, *args, many=False):
        if self.pg:
            import psycopg
            con, sql = psycopg.connect(DATABASE_URL, connect_timeout=10), sql.replace("?", "%s")
        else:
            con = sqlite3.connect(DATA / "game.db", timeout=10)
        try:
            with con:
                cur = con.cursor()
                if not self.ready:
                    for s in SCHEMA:
                        cur.execute(s)
                    self.ready = True
                cur.execute(sql, args)
                return cur.fetchall() if cur.description else []
        finally:
            con.close()


db = DB()
_joins = defaultdict(deque)


class GameError(Exception):
    pass


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def join(name, who):
    name = re.sub(r"\s+", " ", name or "").strip()
    if not re.fullmatch(r"[\w \-'.]{2,20}", name):
        raise GameError("Use 2 to 20 letters, numbers or spaces for your name.")
    if name.lower() == MODEL.lower():
        raise GameError("That name is taken by the model. Pick another.")
    q = _joins[who]
    while q and q[0] < time.time() - 3600:
        q.popleft()
    if len(q) >= 5:
        raise GameError("Too many new players from your network. Try again in an hour.")
    if db.run("select 1 from players where name_key=?", name.lower()):
        raise GameError("Someone already plays under that name. Pick another.")
    pid, token = secrets.token_hex(8), secrets.token_urlsafe(24)
    try:
        db.run("insert into players values (?,?,?,?,?)", pid, digest(token), name, name.lower(), now())
    except Exception as e:  # two people grabbing one name at the same moment
        if "unique" in str(e).lower():
            raise GameError("Someone already plays under that name. Pick another.") from e
        raise
    q.append(time.time())
    return {"id": pid, "token": token, "name": name}


def player(token):
    r = db.run("select id, name from players where token=?", digest(token or "")) if token else []
    return {"id": r[0][0], "name": r[0][1]} if r else None


def linked(account):
    r = db.run("select p.id, p.name from links l join players p on p.id=l.player where l.account=?", account)
    return {"id": r[0][0], "name": r[0][1]} if r else None


def link(account, pid):
    """False if either side already belongs to someone else."""
    return bool(db.run("insert into links values (?,?) on conflict do nothing returning player", account, pid))


def save(pid, year, rnd, picks):
    db.run("""insert into picks values (?,?,?,?,?,?,?) on conflict (player, year, round)
              do update set p1=excluded.p1, p2=excluded.p2, p3=excluded.p3, at=excluded.at""", pid, year, rnd, *picks, now())


def pick_of(pid, year, rnd):
    r = db.run("select p1,p2,p3 from picks where player=? and year=? and round=?", pid, year, rnd)
    return list(r[0]) if r else None


def score(pick, podium):
    pts = sum(EXACT if a == b else ON_PODIUM if a in podium else 0 for a, b in zip(pick, podium))
    return pts + (PERFECT if list(pick) == list(podium) else 0)


def board(year, podiums):
    """podiums: {round: [first, second, third]} for finished races."""
    names = {i: n for i, n in db.run("select id, name from players")}
    names["model"] = MODEL
    out = {}
    for pid, rnd, a, b, c in db.run("select player, round, p1, p2, p3 from picks where year=?", year):
        if pid not in names:
            continue
        r = out.setdefault(pid, {"id": pid, "name": names[pid], "points": 0, "races": 0, "last": None, "lastRound": 0})
        if rnd in podiums:
            s = score([a, b, c], podiums[rnd])
            r["points"] += s
            r["races"] += 1
            if rnd > r["lastRound"]:
                r["last"], r["lastRound"] = s, rnd
    return sorted(out.values(), key=lambda r: (-r["points"], r["races"], r["name"].lower()))
