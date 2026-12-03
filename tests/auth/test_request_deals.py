from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from tests.auth.test_company_context import _owner


@pytest.mark.parametrize("legacy", [True, False], ids=["sm-techno", "sirnice"])
def test_request_conversion_is_explicit_scoped_and_idempotent(auth_api, monkeypatch, legacy):
    api = auth_api.client
    owner, admin = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = auth_api.api.LEGACY_COMPANY_ID if legacy else registry.create_company(
        owner, name="Synthetic SIRNICE", operation_key="request-deal-company",
    )["id"]
    admin = {**admin, "X-Company-Id": company}
    actors = {}
    for username, role in (("creator", "user"), ("colleague", "user"), ("observer", "observer")):
        password = "synthetic-request-deal-password"
        user_id = auth_api.service.create_user(
            username=username, password=password, role=role, full_name=username,
        )
        if not legacy or role == "observer":
            registry.set_membership(owner, company, user_id, "observer" if role == "observer" else "manager")
        actors[username] = (user_id, {**auth_api.bearer(auth_api.login(username, password)), "X-Company-Id": company})
    creator_id, creator = actors["creator"]
    colleague_id, colleague = actors["colleague"]
    _, observer = actors["observer"]
    def create_visible_client(name):
        if legacy:
            response = api.post("/api/crm/clients", headers=creator, json={"documentName": name})
            assert response.status_code == 201, response.text
            return response.json()["client"]["id"]
        db = registry.resolve(owner, company).service.db
        client_id = db.create_crm_client_card({"document_name": name})["id"]
        path = f"/api/crm/clients/{client_id}/allocation"
        allocated = api.put(path, headers=admin, json={"managerId": creator_id, "expectedManagerId": None})
        assert allocated.status_code == 200, allocated.text
        return client_id

    client_id = create_visible_client("Synthetic customer")
    second_client_id = create_visible_client("Second synthetic customer")
    response = api.post("/api/requests", headers=creator, json={
        "operation_key": "deal-example", "contact_name": "Test", "contact_phone": "555-0101", "title": "Test request",
    })
    assert response.status_code == 200, response.text
    request_path = f'/api/requests/{response.json()["request"]["id"]}'
    deal_path = f"{request_path}/deal"
    assert api.get(deal_path, headers=creator).json() == {"deal": None, "canCreate": False}
    assert api.post(deal_path, headers=creator).status_code == 409
    assert api.patch(f"{request_path}/client", headers=creator, json={"client_id": client_id}).status_code == 200
    assert api.get(deal_path, headers=creator).json() == {"deal": None, "canCreate": True}
    assert api.post(deal_path, headers=colleague).status_code == 403
    assert api.post(deal_path, headers=observer).status_code == 403
    barrier = Barrier(2, timeout=5)

    def convert(actor_headers):
        barrier.wait()
        return api.post(deal_path, headers=actor_headers)

    with ThreadPoolExecutor(2) as pool:
        outcomes = list(pool.map(convert, (creator, creator)))
    assert [outcome.status_code for outcome in outcomes] == [200, 200]
    deal = outcomes[0].json()["deal"]
    assert deal == {"id": deal["id"], "title": "Test request", "stage": "requested"}
    expected = {"deal": deal, "canCreate": False}
    assert outcomes[1].json() == expected
    assert api.post(deal_path, headers=admin).json() == expected
    assert api.get(deal_path, headers=observer).json() == expected
    history = api.get(request_path, headers=creator).json()["events"]
    assert [event["kind"] for event in history] == ["created", "client_linked", "deal_created"]
    assert history[-1]["actor_user_id"] == creator_id
    assert api.patch(f"{request_path}/client", headers=creator, json={
        "client_id": second_client_id,
    }).status_code == 409
    grant = f"/api/companies/{company}/members/{colleague_id}/requests-permissions"
    assert api.patch(grant, headers=admin, json={"canViewColleagueRequests": False}).status_code == 200
    assert api.get(deal_path, headers=colleague).status_code == 404

    pipeline_path = f"/api/crm/clients/{client_id}/deals"
    pipeline = api.get(pipeline_path, headers=creator)
    if legacy:
        assert pipeline.status_code == 404
    else:
        assert pipeline.status_code == 200
        assert [(row["id"], row["amount"], row["managerId"]) for row in pipeline.json()["items"]] == [
            (deal["id"], 0, creator_id),
        ]
        assert pipeline.json()["offers"] == pipeline.json()["invoices"] == pipeline.json()["payments"] == []
        change_owner = api.put(f"/api/crm/clients/{client_id}/allocation", headers=admin, json={
            "managerId": colleague_id, "expectedManagerId": creator_id,
        })
        assert change_owner.status_code == 200, change_owner.text
        assert api.get(deal_path, headers=creator).json() == expected
        assert api.post(deal_path, headers=creator).status_code == 404


def test_supplier_can_only_see_the_number_after_handoff(auth_api, monkeypatch):
    api = auth_api.client
    owner, admin = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = auth_api.api.LEGACY_COMPANY_ID
    password = "synthetic-request-supplier-password"
    user_id = auth_api.service.create_user(
        username="supplier", password=password, role="supplier", full_name="Synthetic supplier",
    )
    registry.set_membership(owner, company, user_id, "supplier")
    supplier = {**auth_api.bearer(auth_api.login("supplier", password)), "X-Company-Id": company}
    client_id = auth_api.service.db.create_crm_client_card({"document_name": "Synthetic customer"})["id"]
    request = api.post("/api/requests", headers=admin, json={
        "operation_key": "supply-deal-request",
        "contact_name": "Test",
        "contact_phone": "555-0101",
        "title": "Synthetic customer request",
        "client_id": client_id,
    })
    assert request.status_code == 200, request.text
    request_path = f'/api/requests/{request.json()["request"]["id"]}'
    deal_path = f"{request_path}/deal"
    assert api.get(deal_path, headers=supplier).status_code == 404
    created = api.post(deal_path, headers=admin)
    assert created.status_code == 200, created.text
    assert api.get("/api/supply", headers=supplier).json()["requests"] == []
    assert api.get(deal_path, headers=supplier).status_code == 404
    handoff = api.post(f"{request_path}/handoff", headers=admin, data={"operation_key": "send-deal-request"}, files=[
        ("files", ("test.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf")),
    ])
    assert handoff.status_code == 200, handoff.text
    deal_number = created.json()["deal"]["id"]
    supplier_deal = api.get(deal_path, headers=supplier)
    assert supplier_deal.headers["cache-control"] == "no-store"
    assert supplier_deal.json() == {"deal": {"id": deal_number}, "canCreate": False}
    assert api.post(deal_path, headers=supplier).status_code == 403
