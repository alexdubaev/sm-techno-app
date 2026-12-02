'use client';
import { Table } from '@/components/ui/table';
import { getActiveCompanyId, LEGACY_COMPANY_ID } from '@/lib/company-context';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  ApiRequestError,
  fetchBankUpload,
  fetchBankUploads,
  refreshBankUpload,
  uploadBankStatement,
  downloadBankStatement,
  previewBankPayments,
  commitBankPayments,
} from '@/lib/api';
import type {
  BankCommitRequest,
  BankPreview,
  BankSelection,
  BankUpload,
  BankUploadDetail,
} from '@/lib/bank-types';
import {
  Dialog,
  DialogPortal,
  DialogBackdrop,
  DialogPopup,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { dateLabel, money, errorMessage, monthLabel } from './format';
import { BankOperationCard } from './bank-operation-card';
import { canSelectBankPayment } from './bank-format';
import styles from './bank.module.css';

type PendingConfirmation = { uploadId: number; request: BankCommitRequest };
function readPending(key: string): PendingConfirmation | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (
      value &&
      Number.isInteger(value.uploadId) &&
      typeof value.request?.idempotencyKey === 'string' &&
      Array.isArray(value.request.items) &&
      value.request.items.every(
        (item: BankSelection) =>
          Number.isInteger(item.operationId) &&
          Number.isInteger(item.version) &&
          typeof item.fingerprint === 'string',
      )
    )
      return value;
  } catch {
    /* Storage can be disabled; the current request still keeps its key in memory. */
  }
  return null;
}

export function BankImport({
  userId,
  readOnly = false,
  onClose,
  onChanged,
}: {
  userId: number;
  readOnly?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPortal>
        <DialogBackdrop className={styles.backdrop} />
        <DialogPopup className={styles.modal}>
          <div className={styles.heading}>
            <DialogTitle>Банковские выписки</DialogTitle>
            <button className={styles.button} onClick={onClose}>
              Закрыть
            </button>
          </div>
          <DialogDescription className={styles.muted}>
            {readOnly ? 'История выписок и поступлений по организации.' : 'Общий импорт по организации. Подтверждённые оплаты входят в общие продажи. Начисление менеджеру зависит от закрепления на дату поступления и условий месяца.'}
          </DialogDescription>
          <BankImportContent userId={userId} readOnly={readOnly} onChanged={onChanged} />
        </DialogPopup>
      </DialogPortal>
    </Dialog>
  );
}

export function BankImportContent({
  userId,
  readOnly = false,
  onChanged,
}: {
  userId: number;
  readOnly?: boolean;
  onChanged: () => void;
}) {
  const companyId = getActiveCompanyId();
  const storageKey = companyId && companyId !== LEGACY_COMPANY_ID
    ? `smtechno-bank-confirm:${userId}:${companyId}`
    : `smtechno-bank-confirm:${userId}`;
  const [pending, setPending] = useState(() => readOnly ? null : readPending(storageKey));
  const pendingRef = useRef(pending);
  const committingRef = useRef(false);
  const [uploads, setUploads] = useState<BankUpload[]>([]);
  const [detail, setDetail] = useState<BankUploadDetail | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [preview, setPreview] = useState<{
    data: BankPreview;
    items: BankSelection[];
  } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(true);
  useEffect(() => {
    let active = true;
    fetchBankUploads()
      .then((history) => {
        if (active) setUploads(history.items);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [retry]);

  function acceptDetail(value: BankUploadDetail) {
    setDetail(value);
    setSelected(readOnly ? [] : value.operations.filter(canSelectBankPayment).map((op) => op.id));
    setPreview(null);
  }
  async function action(work: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function storePending(value: PendingConfirmation | null) {
    pendingRef.current = value;
    setPending(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* An in-memory key is sufficient for retries in this window. */
    }
  }
  async function refresh(id: number) {
    acceptDetail(await refreshBankUpload(id));
    setUploads((await fetchBankUploads()).items);
  }
  async function upload(event: SubmitEvent) {
    event.preventDefault();
    if (readOnly || !file) return;
    await action(async () => {
      acceptDetail(await uploadBankStatement(null, file));
      setUploads((await fetchBankUploads()).items);
      setHistoryOpen(false);
      setNotice(
        'Выписка сохранена. Проверьте распределение оплат. Продажи пока не созданы.',
      );
    });
  }
  async function calculatePreview() {
    if (readOnly || !detail) return;
    const items = detail.operations
      .filter((op) => selected.includes(op.id) && canSelectBankPayment(op))
      .map((op) => ({
        operationId: op.id,
        version: op.version,
        fingerprint: op.fingerprint,
      }));
    await action(async () => {
      setPreview({ data: await previewBankPayments(items), items });
    });
  }
  async function confirm() {
    if (readOnly || committingRef.current) return;
    const attempt =
      pendingRef.current ??
      (preview && detail
        ? {
            uploadId: detail.id,
            request: {
              items: preview.items,
              idempotencyKey: crypto.randomUUID(),
            },
          }
        : null);
    if (!attempt) return;
    committingRef.current = true;
    storePending(attempt);
    setBusy(true);
    setError('');
    try {
      const result = await commitBankPayments(attempt.request);
      storePending(null);
      setPreview(null);
      setNotice(
        `Изменение общих продаж: ${result.companyCount ?? result.createdCount} · ${money(result.companyAmount ?? result.amount)}. Менеджерам: ${result.managerCount ?? result.createdCount + result.linkedCount}. Ожидают начисления менеджеру: ${result.pendingManagerCount ?? 0}. Связано с существующими: ${result.linkedCount}.`,
      );
      onChanged();
      window.dispatchEvent(new Event('smtechno-bank-changed'));
      await refresh(attempt.uploadId);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status >= 400 && e.status < 500)
        storePending(null);
      setError(errorMessage(e));
    } finally {
      committingRef.current = false;
      setBusy(false);
    }
  }
  const frozen = busy || pending !== null;
  const selectedOps =
    detail?.operations.filter(
      (op) => selected.includes(op.id) && canSelectBankPayment(op),
    ) ?? [];
  return (
    <div className={styles.body}>
      {error && (
        <div role="alert" className={styles.error}>
          {error}
          <div>
            <button
              className={styles.button}
              disabled={busy}
              onClick={() => {
                setError('');
                setRetry((v) => v + 1);
              }}
            >
              Повторить загрузку
            </button>
          </div>
        </div>
      )}
      {notice && <output className={styles.notice}>{notice}</output>}
      {pending && (
        <section
          className={styles.confirmation}
          aria-label="Незавершённое подтверждение"
        >
          <b>Ответ на подтверждение ещё не получен</b>
          <p className={styles.muted}>
            Повторите тот же запрос: повторных продаж не появится. До получения
            результата другие решения недоступны.
          </p>
          <button data-app-action="primary"
            className={styles.primary}
            disabled={busy}
            onClick={() => void confirm()}
          >
            Повторить подтверждение
          </button>
        </section>
      )}
      {!readOnly && <section className={styles.panel}>
        <h3>Загрузить выписку</h3>
        <p className={styles.muted}>
          XLSX · рублёвый счёт · суммы поступлений полностью с НДС. Файл
          доступен только администраторам.
        </p>
        <form onSubmit={(event) => void upload(event)}>
          <div className={styles.form}>
            <label className={styles.field}>
              Файл выписки XLSX
              <input
                required
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={frozen}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
          <div className="mt-3">
            <button data-app-action="primary"
              type="submit"
              className={styles.primary}
              disabled={frozen || !file}
            >
              {busy ? 'Подождите…' : 'Прочитать выписку'}
            </button>
          </div>
        </form>
      </section>}
      <section className={styles.panel}>
        <div className={styles.heading}>
          <h3>История загрузок</h3>
          <button
            className={styles.button}
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            {historyOpen ? 'Свернуть историю' : 'Открыть историю загрузок'}
          </button>
        </div>
        {historyOpen && (
          <div className={styles.history}>
            {uploads.length ? (
              uploads.map((item) => (
                <button
                  className={styles.button}
                  key={item.id}
                  disabled={frozen}
                  onClick={() =>
                    void action(async () => {
                      acceptDetail(await (readOnly ? fetchBankUpload(item.id) : refreshBankUpload(item.id)));
                      setNotice('');
                    })
                  }
                >
                  <span>
                    {item.organizationName}
                    <br />
                    <span className={styles.muted}>
                      {item.periodStart && dateLabel(item.periodStart)} —{' '}
                      {item.periodEnd && dateLabel(item.periodEnd)} ·{' '}
                      {item.filename}
                    </span>
                  </span>
                </button>
              ))
            ) : (
              <p className={styles.muted}>Сохранённых выписок пока нет.</p>
            )}
          </div>
        )}
      </section>
      {detail && (
        <>
          <section
            className={styles.panel}
            aria-label="Результат чтения выписки"
          >
            <div className={styles.heading}>
              <h3>{detail.organizationName}</h3>
              <div className={styles.actions}>
                {!readOnly && <button
                  className={styles.button}
                  disabled={frozen}
                  onClick={() => void action(() => refresh(detail.id))}
                >
                  Обновить проверки
                </button>}
                <button
                  className={styles.button}
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      await downloadBankStatement(detail.id);
                    })
                  }
                >
                  Скачать исходную выписку
                </button>
              </div>
            </div>
            <p className={styles.muted}>
              {detail.account} · {detail.metadata.bik && `БИК ${detail.metadata.bik} · `}{detail.currency} ·{' '}
              {detail.periodStart && dateLabel(detail.periodStart)} —{' '}
              {detail.periodEnd && dateLabel(detail.periodEnd)} ·{' '}
              Поступлений: {detail.operations.filter((op) => op.direction === 'credit').length}
            </p>
            <div className={styles.metrics}>
              {[
                [
                  'Готово в общие продажи',
                  `${detail.summary.companyReadyCount ?? detail.summary.readyCount} · ${money(detail.summary.companyReadyAmount ?? detail.summary.readyAmount)}`,
                ],
                [
                  'Готово менеджерам',
                  `${detail.summary.readyCount} · ${money(detail.summary.readyAmount)}`,
                ],
                ['Уже учтено', String(detail.summary.accountedCount)],
                ['Требуют проверки', String(detail.summary.reviewCount)],
                ['Исключено', String(detail.summary.excludedCount)],
              ].map(([label, value]) => (
                <div className={styles.metric} key={label}>
                  <span className={styles.muted}>{label}</span>
                  <b>{value}</b>
                </div>
              ))}
            </div>
            <Table unstyled className={styles.reconciliation}>
              <caption>Сверка входящих платежей с выпиской</caption>
              <thead>
                <tr>
                  <th>Оборот</th>
                  <th>В файле</th>
                  <th>Прочитано</th>
                  <th>Разница</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Поступления</th>
                  <td>{money(detail.reconciliation.credit.expected)}</td>
                  <td>{money(detail.reconciliation.credit.read)}</td>
                  <td>{money(detail.reconciliation.credit.difference)}</td>
                </tr>
              </tbody>
            </Table>
            <p className={styles.muted}>
              Остаток на начало: {money(detail.metadata.openingBalance ?? null)}.
              На конец: {money(detail.metadata.closingBalance ?? null)}. «—»
              означает, что значение не указано.
            </p>
            {!detail.reconciliation.valid && (
              <p className={styles.error}>
                Обороты не сошлись. Проведение всей выписки заблокировано.
              </p>
            )}
            {detail.errors.map((item, index) => (
              <p className={styles.error} key={index}>
                {item}
              </p>
            ))}
          </section>
          <div className={styles.actions}>
            <h3>Входящие платежи</h3>
            {!readOnly && <button
              className={styles.button}
              disabled={frozen || detail.status === 'blocked'}
              onClick={() => {
                setSelected(
                  detail.operations
                    .filter(canSelectBankPayment)
                    .map((op) => op.id),
                );
                setPreview(null);
              }}
            >
              Выбрать готовые
            </button>}
          </div>
          <div className={styles.list}>
            {detail.operations.length === 0 && (
              <p className={styles.muted}>В этой выписке нет входящих платежей.</p>
            )}
            {detail.operations.map((op) => (
              <BankOperationCard
                key={`${op.id}:${op.version}`}
                operation={op}
                readOnly={readOnly}
                disabled={frozen}
                selected={selected.includes(op.id)}
                onSelect={(checked) => {
                  setSelected((ids) =>
                    checked
                      ? [...ids, op.id]
                      : ids.filter((id) => id !== op.id),
                  );
                  setPreview(null);
                }}
                onSaved={() =>
                  action(async () => {
                    await refresh(detail.id);
                    onChanged();
                    window.dispatchEvent(new Event('smtechno-bank-changed'));
                  })
                }
              />
            ))}
          </div>
          {!readOnly && !preview && (
            <div className={styles.actions}>
              <p className={styles.muted}>
                Выбрано {selectedOps.length} оплат ·{' '}
                {money(
                  selectedOps.reduce((sum, op) => sum + (op.amount ?? 0), 0),
                )}{' '}
                с НДС
              </p>
              <button data-app-action="primary"
                className={styles.primary}
                disabled={
                  frozen ||
                  !selectedOps.length ||
                  detail.status === 'blocked' ||
                  !detail.reconciliation.valid
                }
                onClick={() => void calculatePreview()}
              >
                Проверить итог перед добавлением
              </button>
            </div>
          )}
          {!readOnly && preview && (
            <section
              className={styles.confirmation}
              aria-label="Изменение продаж и вознаграждения"
            >
              <h3>Результат выбранных оплат</h3>
              <p>Изменение общих продаж: {preview.data.companyCount ?? preview.data.count - preview.data.linkedCount} оплат · {money(preview.data.companyAmount ?? preview.data.amount)} с НДС.</p>
              <p>Начисление менеджерам: {preview.data.managerCount ?? preview.data.count} оплат.</p>
              {(preview.data.pendingManagerCount ?? 0) > 0 && <p className={styles.warning}>Не начислено менеджерам: {preview.data.pendingManagerCount}. Оплаты сохранятся в общих продажах; закрепление и условия можно проверить позже.</p>}
              <h4>Изменение продаж и вознаграждения менеджеров</h4>
              <p className={styles.muted}>
                Связанных с существующими продажами: {preview.data.linkedCount}.
                Они не увеличивают итог повторно.
              </p>
              <div className={styles.effects}>
                {preview.data.effects.map((effect) => (
                  <article
                    className={styles.effect}
                    key={`${effect.managerId}:${effect.month}`}
                  >
                    <b>
                      {effect.managerName} · {monthLabel(effect.month)}
                    </b>
                    <p>
                      Продажи: {money(effect.before.salesTotal)} →{' '}
                      {money(effect.after.salesTotal)}
                    </p>
                    <p>
                      Комиссия: {money(effect.before.commission)} →{' '}
                      {money(effect.after.commission)}
                    </p>
                    <p>
                      Фикс: {money(effect.before.fixed)} →{' '}
                      {money(effect.after.fixed)}
                    </p>
                    <p>
                      Итого начислено: {money(effect.before.income)} →{' '}
                      {money(effect.after.income)}
                    </p>
                  </article>
                ))}
              </div>
              <div className={styles.actions}>
                <button
                  className={styles.button}
                  disabled={frozen}
                  onClick={() => setPreview(null)}
                >
                  Вернуться к выбору
                </button>
                <button data-app-action="primary"
                  className={styles.primary}
                  disabled={frozen}
                  onClick={() => void confirm()}
                >
                  Подтвердить {preview.data.count} оплат
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
