from tests.auth.test_company_context import _owner


def _contract(db, client_id, number, client_name):
    with db.transaction() as conn:
        document_id = conn.execute(
            """INSERT INTO documents(document_type,number,crm_client_id,client_name_snapshot,
               document_date,output_path,created_at,updated_at) VALUES ('contract',?,?,?,'2026-12-01','','t','t')""",
            (number, client_id, client_name),
        ).lastrowid
        conn.execute("INSERT INTO client_document_state(crm_client_id,contract_document_id) VALUES (?,?)",
                     (client_id, document_id))
    return document_id


def test_client_documents_belong_to_the_company_of_the_request(auth_api, monkeypatch):
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-client-documents")
    tenant_headers = {**legacy_headers, "X-Company-Id": company["id"]}
    tenant_db = registry._service(company["id"]).db
    legacy_db = auth_api.service.db

    legacy = [legacy_db.create_crm_client_card({"document_name": f"CMT-{letter}", "full_name": f"CMT-{letter}"})
              for letter in "ABC"]
    tenant = [tenant_db.create_crm_client_card({"document_name": f"SRN-{letter}", "full_name": f"SRN-{letter}"})
              for letter in "AB"]
    # Ids are per-company counters: the same number points at different clients.
    assert [row["id"] for row in legacy[:2]] == [row["id"] for row in tenant]
    _contract(legacy_db, legacy[0]["id"], "CMT-DOC-1", "CMT-A")
    _contract(tenant_db, tenant[0]["id"], "SRN-DOC-1", "SRN-A")

    for index, expected in enumerate(("CMT-A", "CMT-B", "CMT-C")):
        response = auth_api.client.get(f"/api/crm/clients/{legacy[index]['id']}/documents", headers=legacy_headers)
        assert response.status_code == 200, response.text
        assert response.json()["documentDisplayName"] == expected
    for index, expected in enumerate(("SRN-A", "SRN-B")):
        response = auth_api.client.get(f"/api/crm/clients/{tenant[index]['id']}/documents", headers=tenant_headers)
        assert response.status_code == 200, response.text
        assert response.json()["documentDisplayName"] == expected

    legacy_first = auth_api.client.get(f"/api/crm/clients/{legacy[0]['id']}/documents", headers=legacy_headers).json()
    tenant_first = auth_api.client.get(f"/api/crm/clients/{tenant[0]['id']}/documents", headers=tenant_headers).json()
    assert [doc["number"] for doc in legacy_first["documents"]] == ["CMT-DOC-1"]
    assert [doc["number"] for doc in tenant_first["documents"]] == ["SRN-DOC-1"]
    # The third legacy client does not exist in the second company.
    assert auth_api.client.get(f"/api/crm/clients/{legacy[2]['id']}/documents", headers=tenant_headers).status_code == 403
