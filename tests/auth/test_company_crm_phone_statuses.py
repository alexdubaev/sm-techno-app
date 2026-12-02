from tests.auth.test_company_context import _owner


def test_phone_statuses_are_shared_per_client_and_follow_current_assignment(auth_api, monkeypatch):
    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-phone-statuses")
    tenant = {"X-Company-Id": company["id"]}
    admin_headers = {**legacy_headers, **tenant}
    managers = []
    for username in ("phone-manager-one", "phone-manager-two"):
        password = "synthetic-test-password"
        user_id = auth_api.service.create_user(username=username, password=password, role="user", full_name=username)
        registry.set_membership(owner, company["id"], user_id, "manager")
        managers.append((user_id, {**auth_api.bearer(auth_api.login(username, password)), **tenant}))
    (first, first_headers), (second, second_headers) = managers

    db = registry._service(company["id"]).db
    values = {"document_name": "Synthetic client", "is_buyer": True, "phone": "+7 (900) 000-01-01"}
    client_id = db.create_crm_client_card(values)["id"]
    other_client_id = db.create_crm_client_card(values)["id"]
    with db.transaction() as conn:
        conn.execute(
            """INSERT INTO crm_contacts(owner_user_id,crm_client_id,name,phone,created_at,updated_at)
               VALUES (?,?,'Synthetic contact','8 900 000 01 01; +7 (900) 000-01-02 / 555-0101; +81 2345 67890','t','t')""",
            (owner["id"], client_id),
        )

    path = f"/api/crm/clients/{client_id}"
    url = f"{path}/phone-statuses"

    def put(headers, phone, status):
        return http.put(url, headers=headers, json={"phone": phone, "status": status})

    def assert_statuses(headers, expected, target=url):
        response = http.get(target, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json() == {"statuses": expected}

    def assign(manager, expected):
        response = http.put(f"{path}/allocation", headers=admin_headers,
                            json={"managerId": manager, "expectedManagerId": expected})
        assert response.status_code == 200, response.text

    assert http.get(url).status_code == 401
    assert http.get(url, headers=legacy_headers).status_code == 404
    assert put(legacy_headers, "79000000101", "reached").status_code == 404
    assert http.get(url, headers=first_headers).status_code == 403
    assert put(first_headers, "79000000101", "reached").status_code == 403
    assert_statuses(admin_headers, {})
    assign(first, None)

    assert put(first_headers, "+7 (900) 000-01-01", "reached").status_code == 200
    assert put(first_headers, "79000000102", "unreachable").status_code == 200
    statuses = {"79000000101": "reached", "79000000102": "unreachable"}
    assert_statuses(admin_headers, statuses)
    assert_statuses(first_headers, statuses)
    assert_statuses(admin_headers, {}, f"/api/crm/clients/{other_client_id}/phone-statuses")
    assert put(first_headers, "79000000999", "reached").status_code == 400
    assert put(first_headers, "tel:+79000000101", "reached").status_code == 400
    assert put(first_headers, "79000000101/5550101", "reached").status_code == 400
    assert put(first_headers, "79000000101", "unknown").status_code == 400
    assert http.get(url, headers=second_headers).status_code == 403

    other_company = registry.create_company(owner, name="Other company", operation_key="test-phone-statuses-other")
    other_db = registry._service(other_company["id"]).db
    assert other_db.create_crm_client_card(values)["id"] == client_id
    assert_statuses({**legacy_headers, "X-Company-Id": other_company["id"]}, {})

    assign(second, first)
    assert http.get(url, headers=first_headers).status_code == 403
    assert put(first_headers, "79000000101", "unmarked").status_code == 403
    assert_statuses(second_headers, statuses)
    response = put(second_headers, "8 900 000 01 01", "unmarked")
    assert response.status_code == 200, response.text
    assert response.json() == {"statuses": {"79000000102": "unreachable"}}
    assert put(second_headers, "555-0101", "reached").status_code == 200
    assert put(second_headers, "+81 2345 67890", "reached").status_code == 200
    assert put(second_headers, "+71 2345 67890", "reached").status_code == 400
    assert_statuses(admin_headers, {"79000000102": "unreachable", "5550101": "reached", "81234567890": "reached"})

    with db.transaction() as conn:
        conn.execute("DELETE FROM crm_contacts WHERE crm_client_id=?", (client_id,))
    assert put(second_headers, "79000000102", "reached").status_code == 400
    assert_statuses(admin_headers, {})
