"""Статус оплаты по КП: адаптер источника оплат с реестром по компании.

В рабочем коде источников нет: для каждой компании статус «не сверено» с названием рассмотренного
контура учёта. Создание согласия, счёта или отметка менеджера оплатой не считаются. Тесты подставляют
заглушку через `register_payment_source`. Модуль ничего не пишет.
"""

from __future__ import annotations

from typing import Any, Protocol

PAYMENT_STATES = ("unverified", "expected", "partial", "reconciled")
ONEC_CONTOUR = "1С (чтения оплат в приложении нет)"
BANK_CONTOUR = "Банковские выписки и номер счёта в сделке — сопоставление не настроено"
NOT_CONNECTED = "Источник оплат для компании не подключён — сверка не выполняется"


class PaymentSource(Protocol):
    name: str

    def status(self, conn, offer_id: int, acceptance: dict | None) -> dict:
        """PaymentStatus по КП; `acceptance` — текущее активное согласие или None."""


_SOURCES: dict[str, PaymentSource] = {}


def payment_sources() -> dict[str, PaymentSource]:
    """Реестр источников по company_id. В рабочем коде пуст."""
    return _SOURCES


def register_payment_source(company_id: str, source: PaymentSource) -> None:
    """Только для тестов: подключить заглушку источника оплат к компании."""
    _SOURCES[str(company_id)] = source


def payment_source_for(company_id: str) -> PaymentSource | None:
    return payment_sources().get(str(company_id))


def unverified_status(onec_enabled: bool) -> dict[str, Any]:
    return {
        "state": "unverified",
        "source": ONEC_CONTOUR if onec_enabled else BANK_CONTOUR,
        "reason": NOT_CONNECTED,
        "expectedAmount": None,
        "paidAmount": None,
        "unmatchedReceipts": [],
    }


def _amount(value):
    return None if value is None else float(value)


def payment_status(conn, company_id: str, onec_enabled: bool, offer_id: int, acceptance: dict | None) -> dict[str, Any]:
    """PaymentStatus: без источника — «не сверено»; с источником — его ответ, приведённый к контракту."""
    source = payment_source_for(company_id)
    if source is None:
        return unverified_status(onec_enabled)
    raw = source.status(conn, offer_id, acceptance) or {}
    state = raw.get("state")
    if state not in PAYMENT_STATES:
        state = "unverified"
    return {
        "state": state,
        "source": raw.get("source") or getattr(source, "name", None),
        "reason": str(raw.get("reason") or ""),
        "expectedAmount": _amount(raw.get("expectedAmount")),
        "paidAmount": _amount(raw.get("paidAmount")),
        "unmatchedReceipts": [
            {"amount": float(item["amount"]), "date": str(item.get("date") or ""),
             "purpose": str(item.get("purpose") or "")}
            for item in raw.get("unmatchedReceipts") or []
        ],
    }
