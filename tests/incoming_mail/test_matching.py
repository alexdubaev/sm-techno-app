import pytest

from stock_sync_web.incoming_mail_matching import resolve_incoming_client


def test_exact_address_precedes_corporate_domain_and_deduplicates_card():
    result = resolve_incoming_client(
        "parts@client.example",
        {},
        [
            {"client_id": 1, "emails": ["sales@client.example", "parts@client.example"]},
            {"client_id": 2, "emails": ["other@client.example"]},
        ],
    )

    assert result.mode == "suggested_address"
    assert result.client_id == 1
    assert result.reason == "Совпал адрес отправителя"
    assert result.candidate_ids == (1,)


def test_full_corporate_domain_suggests_one_client_but_shared_domain_is_ambiguous():
    clients = [
        {"client_id": 1, "emails": ["sales@client.example"]},
        {"client_id": 2, "emails": ["other@client.example"]},
    ]
    single = resolve_incoming_client("parts@client.example", {}, clients[:1])
    assert single.mode == "suggested_domain"
    assert single.client_id == 1
    assert single.reason == "Совпал корпоративный домен"

    multiple = resolve_incoming_client("parts@client.example", {}, clients)
    assert multiple.mode == "multiple"
    assert multiple.client_id is None
    assert multiple.candidate_ids == (1, 2)


@pytest.mark.parametrize("domain", ["gmail.com", "mail.ru", "yandex.ru"])
def test_public_domain_never_matches_by_domain(domain):
    result = resolve_incoming_client(
        f"sender@{domain}", {}, [{"client_id": 1, "emails": [f"other@{domain}"]}]
    )
    assert result.mode == "none"
    assert result.client_id is None


def test_case_and_idna_normalization_preserve_full_domain_boundary():
    result = resolve_incoming_client(
        "sender@xn--e1afmkfd.xn--p1ai",
        {},
        [{"client_id": 1, "emails": ["office@пример.рф"]}],
    )
    assert result.mode == "suggested_domain"
    assert result.client_id == 1

    subdomain = resolve_incoming_client(
        "sender@client.example", {}, [{"client_id": 1, "emails": ["office@sub.client.example"]}]
    )
    assert subdomain.mode == "none"


def test_no_tax_id_never_creates_a_client_from_email_only():
    result = resolve_incoming_client("nobody@new.example", {}, [])
    assert result.mode == "none"
    assert result.create_local is False


def test_valid_existing_tax_id_matches_and_conflicting_kpp_requires_review():
    candidate = {
        "client_id": 7,
        "inn": "7707083893",
        "kpp": "770701001",
        "legal_type": "legal_entity",
        "legal_name": "ООО Синтетика",
    }
    matched = resolve_incoming_client(
        "other@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "ООО Синтетика"},
        [candidate],
    )
    assert matched.mode == "existing_tax_id"
    assert matched.client_id == 7
    assert matched.create_local is False

    conflict = resolve_incoming_client(
        "other@example.org",
        {"inn": "7707083893", "kpp": "770701001"},
        [{**candidate, "kpp": "770702001"}],
    )
    assert conflict.mode == "review"
    assert conflict.client_id is None


@pytest.mark.parametrize("name", ["АО «Синтетика»", "ООО «Другая Синтетика»", "ООО «Синте-тика»"])
def test_same_inn_and_kpp_preserve_real_company_name_conflicts(name):
    result = resolve_incoming_client(
        "orders@example.test",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "Общество с ограниченной ответственностью «Синтетика»"},
        [{"client_id": 7, "inn": "7707083893", "kpp": "770701001", "legal_name": name}],
    )
    assert result.mode == "review"


def test_unique_existing_tax_id_does_not_require_known_legal_name():
    result = resolve_incoming_client(
        "other@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "ООО Синтетика"},
        [{"client_id": 7, "inn": "7707083893", "kpp": "770701001"}],
    )
    assert result.mode == "existing_tax_id"
    assert result.client_id == 7


def test_complete_ten_digit_tax_requisites_allow_creation_without_legal_type():
    result = resolve_incoming_client(
        "sender@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "ООО Синтетика"},
        [],
    )
    assert result.mode == "create_local"
    assert result.create_local is True


def test_twelve_digit_inn_needs_individual_entrepreneur_evidence_and_no_kpp():
    ready = resolve_incoming_client(
        "sender@example.org",
        {"inn": "500100732259", "legal_name": "ИП Иванов", "legal_type": "individual_entrepreneur"},
        [],
    )
    assert ready.mode == "create_local"

    without_evidence = resolve_incoming_client(
        "sender@example.org", {"inn": "500100732259", "legal_name": "Иванов"}, []
    )
    assert without_evidence.mode == "review"

    with_kpp = resolve_incoming_client(
        "sender@example.org",
        {"inn": "500100732259", "kpp": "770701001", "legal_name": "ИП Иванов", "legal_type": "individual_entrepreneur"},
        [],
    )
    assert with_kpp.mode == "review"

    existing_with_kpp = resolve_incoming_client(
        "sender@example.org",
        {"inn": "500100732259", "kpp": "770701001", "legal_name": "ИП Иванов", "legal_type": "individual_entrepreneur"},
        [{"client_id": 9, "inn": "500100732259", "kpp": "770701001"}],
    )
    assert existing_with_kpp.mode == "review"


def test_contradictory_legal_type_requires_review():
    result = resolve_incoming_client(
        "sender@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "ООО Синтетика", "legal_type": "individual_entrepreneur"},
        [],
    )
    assert result.mode == "review"

    existing = resolve_incoming_client(
        "other@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_type": "individual_entrepreneur"},
        [{"client_id": 7, "inn": "7707083893", "kpp": "770701001", "legal_type": "legal_entity"}],
    )
    assert existing.mode == "review"


def test_repeated_tax_requisites_are_compared_after_format_normalization():
    result = resolve_incoming_client(
        "other@example.org",
        {"inn": ["77 07083893", "7707083893"], "kpp": ["770 701 001", "770701001"], "legal_name": "ООО Синтетика"},
        [{"client_id": 7, "inn": "7707083893", "kpp": "770701001"}],
    )
    assert result.mode == "existing_tax_id"
    assert result.client_id == 7


def test_invalid_or_multiple_tax_ids_never_fall_back_to_sender_email():
    candidate = {"client_id": 7, "emails": ["sender@example.org"]}
    invalid = resolve_incoming_client("sender@example.org", {"inn": "123"}, [candidate])
    assert invalid.mode == "review"
    assert invalid.client_id is None

    ambiguous = resolve_incoming_client(
        "sender@example.org", {"inn": ["7707083893", "7811087303"]}, [candidate]
    )
    assert ambiguous.mode == "review"
    assert ambiguous.client_id is None


def test_new_local_client_requires_explicit_complete_legal_requisites():
    ready = resolve_incoming_client(
        "sender@example.org",
        {"inn": "7707083893", "kpp": "770701001", "legal_name": "ООО Синтетика", "legal_type": "legal_entity"},
        [],
    )
    assert ready.mode == "create_local"
    assert ready.create_local is True

    incomplete = resolve_incoming_client("sender@example.org", {"inn": "7707083893"}, [])
    assert incomplete.mode == "review"
    assert incomplete.create_local is False
