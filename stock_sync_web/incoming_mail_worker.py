"""Background orchestration for explicitly selected, read-only IMAP mailboxes."""

from __future__ import annotations

import logging
import re
import sqlite3
from dataclasses import replace
from datetime import datetime
from uuid import uuid4

from stock_sync_web.incoming_mail_extraction import IncomingMailLimitError, extract_incoming_mail
from stock_sync_web.incoming_mail_reader import MailReadError, establish_boundary, read_new_messages
from stock_sync_web.incoming_mail_store import Activation, IncomingMailInvalid, MAX_MAILBOXES, _utcnow


LOGGER = logging.getLogger(__name__)
_PARTS_EVIDENCE = re.compile(
    r"запчаст|запасн\w+\s+част|подшипник|фильтр|прокладк|форсунк|каталожн\w+\s+номер|"
    r"\b(?:parts?|bearing|gasket|filter|spare)\b", re.IGNORECASE,
)


class IncomingMailWorker:
    def __init__(
        self, store, *, read_batch=read_new_messages, read_boundary=establish_boundary,
        extract=extract_incoming_mail,
    ):
        self.store = store
        self.read_batch = read_batch
        self.read_boundary = read_boundary
        self.extract = extract

    def configure(self, context, *, enabled, mailbox_ids):
        expected, was_enabled, old = self.store.configuration_snapshot(context)
        if not isinstance(enabled, bool):
            raise IncomingMailInvalid("Проверьте переключатель пилота.")
        if not enabled:
            if not was_enabled:
                return self.store.settings(context)
            return self.store.save_configuration(
                context, expected=expected, enabled=False, entries={}, activations={},
            )
        if (
            not isinstance(mailbox_ids, (list, tuple)) or not 1 <= len(mailbox_ids) <= MAX_MAILBOXES
            or any(not isinstance(value, str) or not 1 <= len(value) <= 64 for value in mailbox_ids)
            or len(set(mailbox_ids)) != len(mailbox_ids)
        ):
            raise IncomingMailInvalid("Выберите подключённые ящики для пилота.")
        entries = self.store.inventory(context)
        if not set(mailbox_ids) <= entries.keys():
            raise IncomingMailInvalid("Выберите только подключённые ящики для пилота.")

        activations = {}
        for mailbox_id in mailbox_ids:
            entry = entries[mailbox_id]
            previous = old.get(mailbox_id) if was_enabled else None
            if previous and not self.store.activation_paused(entry, previous):
                activations[mailbox_id] = previous
                continue
            try:
                boundary = self.read_boundary(entry.account)
            except MailReadError:
                raise IncomingMailInvalid("Не удалось проверить подключённый ящик. Попробуйте ещё раз.") from None
            activations[mailbox_id] = Activation(
                entry.context.company_id, mailbox_id, uuid4().hex, _utcnow(),
                boundary.uidvalidity, boundary.uidnext,
            )
        if was_enabled and activations == old:
            return self.store.settings(context)
        return self.store.save_configuration(
            context, expected=expected, enabled=True, entries=entries, activations=activations,
        )

    def poll_once(self):
        saved = 0
        for owner_id, activation in self.store.polling_selections():
            try:
                target = self.store.begin_poll(owner_id, activation)
                if target is not None:
                    saved += self._poll(target)
            except (OSError, sqlite3.Error):
                LOGGER.warning("Incoming mail pilot temporarily could not poll a configured mailbox")
        return saved

    def _poll(self, target):
        activation = target.activation
        enabled_at = datetime.fromisoformat(activation.enabled_at)
        try:
            batch = self.read_batch(target.account, activation.uidvalidity, target.next_uid, enabled_at)
        except MailReadError as exc:
            if exc.code == "uidvalidity_changed":
                self.store.pause_mailbox(target)
            return 0
        if not self.store.poll_is_current(target):
            return 0
        parsed = []
        for received in batch.messages:
            if received.internal_date <= enabled_at:
                continue
            if self.extract is not extract_incoming_mail and not self.store.poll_is_current(target):
                return 0
            try:
                extracted = self.extract(received.raw)
            except IncomingMailLimitError:
                parsed.append((received, None))
                continue
            if (
                extracted.classification == "review" and not extracted.items
                and not _PARTS_EVIDENCE.search(extracted.subject + "\n" + extracted.body)
            ):
                extracted = replace(extracted, classification="ignore")
            parsed.append((received, extracted))
        return self.store.accept_batch(target, batch, parsed)
