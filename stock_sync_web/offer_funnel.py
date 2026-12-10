"""Воронка КП руководителя: время ответа снабжения и отправки, цепочки КП, шаги, причины потери.

Только чтение. Видимость КП — `list_commercial_offers_for_user` (admin и наблюдатель видят всю
компанию), стадия — `offer_actions.offer_stage`, оплата — адаптер `offer_payments`. Все КП одной заявки
образуют одну цепочку: в количестве и сумме она считается один раз (сумма последнего отправленного КП).
Период — даты МСК включительно; время хранится наивной UTC-строкой.
"""

from __future__ import annotations

import re
import statistics
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from stock_sync_web.company_context import CompanyContext
from stock_sync_web.observer_access import can_view_admin_data
from stock_sync_web.offer_acceptance import OfferAcceptance
from stock_sync_web.offer_actions import LOSS_REASONS, OfferActions, offer_stage
from stock_sync_web.offer_payments import payment_source_for, payment_status

METRIC_IDS = (
    "supply_response", "answer_to_send", "sent_chains", "accepted", "paid_conversion", "no_next_step",
    "loss_reasons", "no_contact_share",
)
LOSS_LABELS = {"price": "Цена", "deadline": "Срок", "no_part": "Нет детали", "no_answer": "Нет ответа",
               "not_fit": "Не подошло"}
MAX_DAYS = 92
DEFAULT_DAYS = 7
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

LABELS = {
    "supply_response": "Заявка → ответ снабжения",
    "answer_to_send": "Ответ снабжения → первая отправка КП",
    "sent_chains": "Отправленные КП",
    "accepted": "Согласовано",
    "paid_conversion": "Конверсия в сверенную оплату",
    "no_next_step": "Открытые КП без следующего шага",
    "loss_reasons": "Причины потери",
    "no_contact_share": "Отправлено без запланированного контакта",
}
BASIS = {
    "supply_response": "Заявки, переданные в снабжение в периоде; время до первого ответа снабжения, календарные часы",
    "answer_to_send": "Заявки с первым ответом снабжения в периоде; время до самой ранней отмеченной вручную "
                      "отправки КП заявки (восстановленные из прежней отметки не учитываются), календарные часы",
    "sent_chains": "Цепочки КП с первой отправкой в периоде; КП одной заявки — одна цепочка, сумма — "
                   "последнего отправленного КП",
    "accepted": "Отправленные цепочки периода, по которым есть активное согласие клиента или КП закрыто как "
                "выигранное; сумма — последнего отправленного КП",
    "paid_conversion": "Отправленные цепочки периода со сверенной оплатой",
    "no_next_step": "Снимок на момент запроса: отправленные цепочки без закрытия и согласия, без активного "
                    "перезвона ни по одному КП",
    "loss_reasons": "КП, закрытые в периоде; цепочка один раз — по последнему закрытому КП",
    "no_contact_share": "Отправленные цепочки периода, по КП которых ни разу не назначался перезвон",
}
SOURCES = {
    "supply_response": "Передача в снабжение и первое сообщение-ответ снабжения",
    "answer_to_send": "Ответ снабжения и первая отметка «Отправлено» у КП заявки",
    "sent_chains": "Журнал КП: первая отметка «Отправлено», связь заявка ↔ КП",
    "accepted": "Согласия клиента по КП и закрытия «Выиграно / счёт выставлен»",
    "paid_conversion": "Источник оплат компании",
    "no_next_step": "Журнал КП, закрытия, согласия и перезвоны по КП",
    "loss_reasons": "Закрытия КП с причиной",
    "no_contact_share": "Перезвоны по КП (напоминания CRM с КП, любой статус)",
}
UNITS = {"supply_response": "hours", "answer_to_send": "hours", "sent_chains": "count", "accepted": "count",
         "paid_conversion": "percent",
         "no_next_step": "count", "loss_reasons": "count", "no_contact_share": "percent"}


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(str(value)[:19])


def _hours(start: str, end: str) -> float:
    return max(0.0, (_parse(end) - _parse(start)).total_seconds() / 3600)


def _round(value):
    return None if value is None else round(value, 2)


def _percent(part, whole):
    return None if not whole else round(part * 100 / whole, 2)


def _date(value, name) -> date:
    if not isinstance(value, str) or not _DATE.match(value):
        raise HTTPException(422, f"Укажите {name} в формате ГГГГ-ММ-ДД.")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(422, f"Укажите {name} в формате ГГГГ-ММ-ДД.") from exc


class OfferFunnel:
    def __init__(self, context: CompanyContext):
        self.context = context
        self.service = context.service
        self.db = context.service.db
        self.actor = context.actor

    # --- период ---------------------------------------------------------------------------------

    def _period(self, start, end, now):
        zone = self.context.timezone
        today = now.astimezone(zone).date()
        last = today if end is None else _date(end, "конец периода")
        first = last - timedelta(days=DEFAULT_DAYS - 1) if start is None else _date(start, "начало периода")
        if first > last:
            raise HTTPException(422, "Начало периода позже конца.")
        if (last - first).days + 1 > MAX_DAYS:
            raise HTTPException(422, f"Период — не больше {MAX_DAYS} дней.")

        def bound(day):
            instant = datetime.combine(day, time.min, zone).astimezone(timezone.utc).replace(tzinfo=None)
            return instant.isoformat(timespec="seconds")

        return first, last, bound(first), bound(last + timedelta(days=1))

    # --- данные ---------------------------------------------------------------------------------

    @staticmethod
    def _requests(conn):
        return [dict(row) for row in conn.execute(
            """SELECT r.id, r.request_number, r.creator_user_id, r.creator_name,
                      COALESCE(NULLIF(c.document_name, ''), NULLIF(c.full_name, ''), NULLIF(c.name, ''),
                               NULLIF(r.client_name, ''), r.contact_name, '') AS client_name,
                      s.sent_at,
                      (SELECT MIN(m.created_at) FROM request_messages m
                       WHERE m.request_id = r.id AND m.kind = 'answer') AS first_answer_at
               FROM customer_requests r
               LEFT JOIN request_supply s ON s.request_id = r.id
               LEFT JOIN crm_clients c ON c.id = r.client_id
               ORDER BY r.id"""
        )]

    def _offers(self, conn):
        rows = self.service.list_commercial_offers_for_user(user_id=int(self.actor["id"]), is_admin=True)
        states = OfferActions(self.service).states(conn, [row["id"] for row in rows], with_last=False)
        reminded = {int(row[0]) for row in conn.execute(
            "SELECT DISTINCT offer_id FROM crm_reminders WHERE offer_id IS NOT NULL",
        )}
        offers = []
        for row in rows:
            state = states[int(row["id"])]
            offers.append({
                **row,
                "closure": state["closure"],
                "accepted_at": state["accepted_at"],
                "callback": state["callback"],
                "reminded": int(row["id"]) in reminded,
                "stage": offer_stage({
                    "closure": state["closure"], "accepted_at": state["accepted_at"],
                    "first_sent_at": row.get("first_sent_at"), "sent_at": row.get("sent_at"),
                }),
            })
        return offers

    @staticmethod
    def _chains(offers):
        chains: dict[str, list[dict]] = {}
        for offer in offers:
            key = f"request:{offer['request_id']}" if offer.get("request_id") else f"offer:{offer['id']}"
            chains.setdefault(key, []).append(offer)
        return chains

    # --- записи ---------------------------------------------------------------------------------

    @staticmethod
    def _request_item(row, at, hours=None):
        return {
            "kind": "request", "request_id": int(row["id"]), "request_number": row["request_number"] or None,
            "offer_id": None, "offer_number": None, "client_name": row["client_name"] or "",
            "responsible_name": row["creator_name"] or "", "at": at, "value_hours": _round(hours), "amount": None,
            "reason": None,
        }

    @staticmethod
    def _chain_item(offer, at, reason=None):
        return {
            "kind": "chain", "request_id": int(offer["request_id"]) if offer.get("request_id") else None,
            "request_number": offer.get("request_number") or None, "offer_id": int(offer["id"]),
            "offer_number": offer.get("number") or None, "client_name": offer.get("client_name_snapshot") or "",
            "responsible_name": offer.get("created_by_name") or "", "at": at, "value_hours": None,
            "amount": float(offer.get("total_amount") or 0), "reason": reason,
        }

    @staticmethod
    def _metric(metric_id, *, value, count, denominator=None, total=None, state="ok", hours=None, breakdown=None):
        result = {
            "id": metric_id, "label": LABELS[metric_id], "value": value, "unit": UNITS[metric_id], "count": count,
            "denominator": denominator, "sum": None if total is None else round(total, 2), "state": state,
            "period_basis": BASIS[metric_id], "source": SOURCES[metric_id],
        }
        if hours is not None:
            result["median_hours"] = _round(statistics.median(hours)) if hours else None
            result["avg_hours"] = _round(statistics.fmean(hours)) if hours else None
        if breakdown is not None:
            result["breakdown"] = breakdown
        return result

    # --- расчёт ---------------------------------------------------------------------------------

    def build(self, *, start=None, end=None, responsible_id=None, metric=None, items=False, reason=None,
              now: datetime | None = None) -> dict[str, Any]:
        if not can_view_admin_data(self.actor):
            raise HTTPException(403, "Воронка КП доступна администратору и наблюдателю.")
        if items and metric not in METRIC_IDS:
            raise HTTPException(422, "Укажите метрику для списка.")
        if reason is not None and reason not in LOSS_REASONS:
            raise HTTPException(422, "Неизвестная причина потери.")
        now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        first, last, lo, hi = self._period(start, end, now)

        def in_period(value):
            return bool(value) and lo <= str(value)[:19] < hi

        def mine(user_id):
            return responsible_id is None or (user_id is not None and int(user_id) == int(responsible_id))

        with self.db.connect() as conn:
            requests = self._requests(conn)
            offers = self._offers(conn)
            chains = self._chains(offers)
            lists: dict[str, list[dict]] = {}
            metrics = []

            # Заявка → ответ снабжения.
            transferred = [row for row in requests if in_period(row["sent_at"]) and mine(row["creator_user_id"])]
            answered = [(row, _hours(row["sent_at"], row["first_answer_at"]))
                        for row in transferred if row["first_answer_at"]]
            lists["supply_response"] = [self._request_item(row, row["sent_at"], h) for row, h in answered]
            hours = [h for _, h in answered]
            metrics.append(self._metric(
                "supply_response", value=_round(statistics.median(hours)) if hours else None, count=len(answered),
                denominator=len(transferred), hours=hours, state="ok" if hours else "no_data",
            ))

            # Ответ → первая отметка отправки (legacy исключены — они в покрытии).
            by_request: dict[int, list[dict]] = {}
            for offer in offers:
                if offer.get("request_id"):
                    by_request.setdefault(int(offer["request_id"]), []).append(offer)
            with_answer = [row for row in requests
                           if in_period(row["first_answer_at"]) and mine(row["creator_user_id"])]
            sends = []
            for row in with_answer:
                marks = [offer["first_sent_at"] for offer in by_request.get(int(row["id"]), [])
                         if offer.get("first_sent_at") and offer.get("first_sent_source") != "legacy"]
                if marks:
                    sends.append((row, _hours(row["first_answer_at"], min(marks))))
            lists["answer_to_send"] = [self._request_item(row, row["first_answer_at"], h) for row, h in sends]
            hours = [h for _, h in sends]
            metrics.append(self._metric(
                "answer_to_send", value=_round(statistics.median(hours)) if hours else None, count=len(sends),
                denominator=len(with_answer), hours=hours, state="ok" if hours else "no_data",
            ))

            # Отправленные цепочки периода.
            sent_chains = []
            for chain in chains.values():
                sent = [offer for offer in chain if offer.get("first_sent_at")]
                if not sent:
                    continue
                first_send = min(str(offer["first_sent_at"]) for offer in sent)
                latest = max(sent, key=lambda offer: (str(offer["first_sent_at"]), int(offer["id"])))
                if in_period(first_send) and mine(latest.get("created_by_user_id")):
                    sent_chains.append((chain, latest, first_send))
            lists["sent_chains"] = [self._chain_item(latest, at) for _, latest, at in sent_chains]
            sent_total = sum(float(latest.get("total_amount") or 0) for _, latest, _ in sent_chains)
            metrics.append(self._metric(
                "sent_chains", value=len(sent_chains), count=len(sent_chains), total=sent_total,
            ))

            # Согласовано: отправленные цепочки периода с активным согласием или закрытием «выиграно».
            agreed = [(latest, at) for chain, latest, at in sent_chains if any(
                offer["accepted_at"] or (offer["closure"] and offer["closure"]["reason"] == "won") for offer in chain
            )]
            lists["accepted"] = [self._chain_item(latest, at) for latest, at in agreed]
            metrics.append(self._metric(
                "accepted", value=len(agreed), count=len(agreed), denominator=len(sent_chains),
                total=sum(float(latest.get("total_amount") or 0) for latest, _ in agreed),
            ))

            # Конверсия в сверенную оплату: только при подключённом источнике.
            if payment_source_for(self.context.company_id) is None:
                lists["paid_conversion"] = []
                metrics.append(self._metric(
                    "paid_conversion", value=None, count=0, denominator=len(sent_chains), state="unverified",
                ))
            else:
                acceptance = OfferAcceptance(self.context)
                paid = []
                for chain, latest, at in sent_chains:
                    if any(payment_status(
                        conn, self.context.company_id, bool(self.service.onec_enabled), int(offer["id"]),
                        acceptance._active(conn, int(offer["id"])),
                    )["state"] == "reconciled" for offer in chain):
                        paid.append((latest, at))
                lists["paid_conversion"] = [self._chain_item(latest, at) for latest, at in paid]
                metrics.append(self._metric(
                    "paid_conversion", value=_percent(len(paid), len(sent_chains)), count=len(paid),
                    denominator=len(sent_chains), total=sum(float(o.get("total_amount") or 0) for o, _ in paid),
                    state="ok" if sent_chains else "no_data",
                ))

            # Без следующего шага — снимок на сейчас.
            idle = []
            for chain in chains.values():
                open_sent = [offer for offer in chain if offer["stage"] == "sent"]
                if not open_sent or any(offer["stage"] == "accepted" for offer in chain):
                    continue
                if any(offer["callback"] for offer in chain):
                    continue
                latest = max(open_sent, key=lambda offer: (str(offer.get("first_sent_at") or offer.get("sent_at")),
                                                           int(offer["id"])))
                if mine(latest.get("created_by_user_id")):
                    idle.append(latest)
            lists["no_next_step"] = [
                self._chain_item(offer, offer.get("first_sent_at") or offer.get("sent_at")) for offer in idle
            ]
            metrics.append(self._metric(
                "no_next_step", value=len(idle), count=len(idle),
                total=sum(float(offer.get("total_amount") or 0) for offer in idle),
            ))

            # Причины потери: закрытые в периоде, цепочка один раз.
            losses = []
            for chain in chains.values():
                closed = [offer for offer in chain if offer["closure"] and in_period(offer["closure"]["closedAt"])]
                if not closed:
                    continue
                latest = max(closed, key=lambda offer: (str(offer["closure"]["closedAt"]), int(offer["id"])))
                # «Выиграно» — не потеря: цепочка, закрытая выигрышем, в причины потери не входит.
                if latest["closure"]["reason"] != "won" and mine(latest.get("created_by_user_id")):
                    losses.append(latest)
            breakdown = []
            for key in LOSS_REASONS:
                group = [offer for offer in losses if offer["closure"]["reason"] == key]
                if group:
                    breakdown.append({"key": key, "label": LOSS_LABELS[key], "count": len(group),
                                      "sum": round(sum(float(o.get("total_amount") or 0) for o in group), 2)})
            lists["loss_reasons"] = [
                self._chain_item(offer, offer["closure"]["closedAt"], offer["closure"]["reason"]) for offer in losses
                if reason is None or offer["closure"]["reason"] == reason
            ]
            metrics.append(self._metric(
                "loss_reasons", value=len(losses), count=len(losses),
                total=sum(float(offer.get("total_amount") or 0) for offer in losses), breakdown=breakdown,
            ))

            # Доля отправленных цепочек без запланированного контакта (пилот).
            silent = [(latest, at) for chain, latest, at in sent_chains
                      if not any(offer["reminded"] for offer in chain)]
            lists["no_contact_share"] = [self._chain_item(latest, at) for latest, at in silent]
            metrics.append(self._metric(
                "no_contact_share", value=_percent(len(silent), len(sent_chains)), count=len(silent),
                denominator=len(sent_chains), state="ok" if sent_chains else "no_data",
            ))

            coverage = self._coverage(conn, offers)

        result = {
            "company_name": self.context.company_name, "start": first.isoformat(), "end": last.isoformat(),
            "metrics": metrics, "coverage": coverage,
        }
        if items:
            result["items"] = lists[metric]
        return result

    @staticmethod
    def _coverage(conn, offers) -> dict[str, Any]:
        requests_since = conn.execute("SELECT MIN(created_at) FROM customer_requests").fetchone()[0]
        links_since = conn.execute("SELECT MIN(created_at) FROM request_offers").fetchone()[0]
        sent = [offer for offer in offers if offer.get("first_sent_at")]
        legacy = sum(1 for offer in sent if offer.get("first_sent_source") == "legacy")
        note = (
            "Время до ответа и отправки считается только по заявкам и связям заявка ↔ КП, которые есть в данных; "
            "более ранней истории нет. "
            f"У {legacy} из {len(sent)} отправленных КП первая отправка восстановлена из прежней отметки "
            "«Отправлено»: они входят в число и сумму цепочек, но не во время «ответ → отправка»."
        )
        return {
            "requests_since": requests_since, "request_offer_links_since": links_since,
            "sent_offers": len(sent), "legacy_first_sent": legacy, "note": note,
        }
