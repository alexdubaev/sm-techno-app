"""Удаление КП admin не стирает историю согласия клиента (синтетические данные, обе компании).

`commercial_offer_acceptances` и `commercial_offer_acceptance_lines` связаны с КП через ON DELETE CASCADE,
поэтому КП с любой записью согласия — активной или отменённой — удалять нельзя (ADR 0022).
"""

from tests.auth.test_offer_acceptance import TEN_LINES, _accept, _lines, _offer_rows, _request_offer
from tests.auth.test_offer_actions import _mark_sent
from tests.auth.test_request_lines import COMPANIES
from tests.auth.test_request_offers import _ctx

BLOCKED = "У КП есть история согласия клиента — удалить его нельзя. Закройте КП с причиной."


def _history(ctx, offer_id):
    with ctx.db.transaction() as conn:
        acceptances = [tuple(row) for row in conn.execute(
            "SELECT * FROM commercial_offer_acceptances WHERE offer_id = ? ORDER BY id", (offer_id,),
        )]
        lines = [tuple(row) for row in conn.execute(
            """SELECT l.* FROM commercial_offer_acceptance_lines l
               JOIN commercial_offer_acceptances a ON a.id = l.acceptance_id
               WHERE a.offer_id = ? ORDER BY l.acceptance_id, l.offer_line_id""",
            (offer_id,),
        )]
    return acceptances, lines


def _sent_offer_with_acceptance(ctx, key):
    _, offer = _request_offer(ctx, TEN_LINES, key=f"delete-offer-{key}")
    first, _ = _lines(ctx, offer["id"])
    _mark_sent(ctx, offer["id"])
    accepted = _accept(ctx, offer["id"], [{"lineId": first["id"], "qty": 7}], key=f"delete-acceptance-{key}")
    assert accepted.status_code == 200, accepted.text
    return offer, accepted.json()["acceptance"]


def _delete(ctx, offer_id, headers=None):
    return ctx.api.delete(f"/api/commercial-offers/{offer_id}", headers=headers or ctx.admin)


@COMPANIES
def test_offer_with_active_or_revoked_acceptance_is_not_deleted(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)

    active, _ = _sent_offer_with_acceptance(ctx, "active")
    revoked, acceptance = _sent_offer_with_acceptance(ctx, "revoked")
    response = ctx.api.post(
        f"/api/commercial-offers/{revoked['id']}/acceptance/revoke",
        headers=ctx.creator, json={"acceptanceId": acceptance["id"]},
    )
    assert response.status_code == 200, response.text

    for offer in (active, revoked):
        offer_before, history_before = _offer_rows(ctx, offer["id"]), _history(ctx, offer["id"])
        assert history_before[0] and history_before[1]
        rejected = _delete(ctx, offer["id"])
        assert (rejected.status_code, rejected.json()["detail"]) == (409, BLOCKED)
        # КП, его строки, согласие и строки согласия не тронуты: удаление откатилось целиком.
        assert _offer_rows(ctx, offer["id"]) == offer_before
        assert _history(ctx, offer["id"]) == history_before
        assert ctx.api.get(f"/api/commercial-offers/{offer['id']}", headers=ctx.creator).status_code == 200


@COMPANIES
def test_offer_without_acceptance_is_still_deleted(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    _, draft = _request_offer(ctx, TEN_LINES, key="delete-offer-draft")
    _, sent = _request_offer(ctx, TEN_LINES, key="delete-offer-sent")
    _mark_sent(ctx, sent["id"])

    assert _delete(ctx, draft["id"], headers=ctx.creator).status_code == 403
    for offer in (draft, sent):
        deleted = _delete(ctx, offer["id"])
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"ok": True}
        with ctx.db.transaction() as conn:
            assert conn.execute("SELECT count(*) FROM commercial_offers WHERE id = ?", (offer["id"],)).fetchone()[0] == 0
            assert conn.execute(
                "SELECT count(*) FROM commercial_offer_lines WHERE offer_id = ?", (offer["id"],),
            ).fetchone()[0] == 0
    assert _delete(ctx, draft["id"]).status_code == 404
