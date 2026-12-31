"""These use the network."""
from app import store


def test_fastf1_agrees_with_f1db():
    ff = store.fastf1_results(2026, "race")
    assert len(ff) == 23
    db = {(r["round"], r["driver_id"]): r["position_number"] for r in store.q(
        "select r.round,x.driver_id,x.position_number from race r join race_data x on x.race_id=r.id and x.type='RACE_RESULT' where r.year=2026")}
    diff = [(n, e["driver"], e["pos"], db.get((n, e["driver"]))) for n, es in ff.items() for e in es
            if e["pos"] != db.get((n, e["driver"]))]
    assert not diff
