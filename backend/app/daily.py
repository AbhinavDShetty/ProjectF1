"""The daily track question and the streaks built on it. Days are whole days since 1970 on the visitor's own clock."""
import time

from . import game

M = 0xFFFFFFFF


def mix(n):
    x = ((n ^ 0x9E3779B9) & M) * 0x85EBCA6B & M
    x ^= x >> 13
    x = x * 0xC2B2AE35 & M
    return x ^ (x >> 16)


def near(day):
    """Somewhere on Earth it is this day right now."""
    return abs(day - int(time.time() // 86400)) <= 1


def question(day, circuits):
    """The day's circuit and four choices, the same for everyone."""
    pool = sorted((c for c in circuits if c["path"] and c["races"] >= 5), key=lambda c: c["id"])
    pick = pool[mix(day) % len(pool)]
    rest, opts, i = [c for c in pool if c is not pick], [pick], 1
    while len(opts) < 4:
        c = rest[mix(day * 31 + i) % len(rest)]
        if c not in opts:
            opts.append(c)
        i += 1
    return pick, sorted(opts, key=lambda c: mix(day + len(c["id"]) * 7 + ord(c["id"][0])))


def history(account):
    return game.db.run("select day, correct, pick from daily where account=? order by day", account)


def answer(account, day, pick, right):
    """The first answer of a day counts; later ones change nothing."""
    game.db.run("insert into daily values (?,?,?,?) on conflict (account, day) do nothing", account, day, pick, int(right))


def streak(rows, today):
    """A streak is right answers on days in a row. It survives until today's question is missed or answered wrongly."""
    days = {d: c for d, c, *_ in rows}
    at = today if today in days else today - 1
    now = 0
    while days.get(at - now):
        now += 1
    best = run = 0
    for d in sorted(days):
        run = (run + 1 if days.get(d - 1) else 1) if days[d] else 0
        best = max(best, run)
    return {"current": now, "best": best, "right": sum(1 for c in days.values() if c), "played": len(days), "days": [[d, c] for d, c in sorted(days.items())]}
