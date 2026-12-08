"""Background orchestration for explicitly selected, read-only IMAP mailboxes."""

from __future__ import annotations

import logging
import sqlite3
from dataclasses import replace
from datetime import datetime
from time import monotonic
from uuid import uuid4

from stock_sync_web.incoming_mail_extraction import IncomingMailLimitError, extract_incoming_mail
from stock_sync_web.incoming_mail_reader import MailReadError, establish_boundary, read_new_messages
from stock_sync_web.incoming_mail_store import Activation, IncomingMailInvalid, _utcnow


LOGGER = logging.getLogger(__name__)
_PARSE_BUDGET_SECONDS = 18.0


class IncomingMailWorker:
    def __init__(
        self, store, *, read_batch=read_new_messages, read_boundary=establish_boundary,
        extract=extract_incoming_mail,
    ):
        self.store = store
        self.read_batch = read_batch
        self.read_boundary = read_boundary
        self.extract = extract

    def configure(self, context, *, enabled, mailbox_ids, owner_id=None, company_id=None):
        snapshot = self.store.configuration_snapshot(context, owner_id=owner_id, company_id=company_id)
        if not isinstance(enabled, bool):
            raise IncomingMailInvalid("Проверьте настройку обработки писем.")
        if not enabled:
            return self.store.save_configuration(context, snapshot, None)
        if snapshot.account is None or list(mailbox_ids) != [snapshot.account.id]:
            raise IncomingMailInvalid("Выберите подключённый ящик пользователя.")
        activation = snapshot.activation
        if activation is None or snapshot.paused:
            try:
                boundary = self.read_boundary(snapshot.account)
            except MailReadError:
                raise IncomingMailInvalid("Не удалось проверить подключённый ящик. Попробуйте ещё раз.") from None
            activation = Activation(
                snapshot.context.company_id, snapshot.account.id, uuid4().hex, _utcnow(),
                boundary.uidvalidity, boundary.uidnext,
            )
        return self.store.save_configuration(context, snapshot, activation)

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
        deadline = monotonic() + _PARSE_BUDGET_SECONDS
        for received in batch.messages:
            if received.internal_date <= enabled_at:
                continue
            if parsed and monotonic() >= deadline:
                # Restart at the first unread UID on the next cycle, after this batch commits.
                batch = replace(batch, next_uid=received.uid,
                                skipped=tuple(item for item in batch.skipped if item.uid < received.uid))
                break
            if self.extract is not extract_incoming_mail and not self.store.poll_is_current(target):
                return 0
            try:
                parsed.append((received, self.extract(received.raw)))
            except IncomingMailLimitError:
                parsed.append((received, None))
        return self.store.accept_batch(target, batch, parsed)
