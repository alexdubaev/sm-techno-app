'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { PilotWorkbookPreview } from '@/lib/incoming-mail-api';
import { draftItemFields } from './incoming-mail-draft-review';

type DraftWorkbookProps = {
  onDownload: () => void;
  onPreview: (file: File, show: (preview: PilotWorkbookPreview) => void) => void;
  onApply: (file: File, token: string) => Promise<'applied' | 'stale' | 'retry'>;
  version: number;
  applied: boolean;
  busy: boolean;
  editing: boolean;
  readOnly: boolean;
};

const maxWorkbookBytes = 1024 * 1024;

export function IncomingMailDraftWorkbook({
  onDownload, onPreview, onApply, version, applied, busy, editing, readOnly,
}: DraftWorkbookProps) {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLOutputElement>(null);
  const [preview, setPreview] = useState<{ file: File; result: PilotWorkbookPreview; invalidated?: boolean }>();
  const [fileError, setFileError] = useState<string>();
  const canUpload = !busy && !editing && !readOnly;
  const stale = preview && (preview.invalidated || preview.result.version !== version);
  const showApplied = applied && !preview && !fileError;

  useEffect(() => {
    if (showApplied) statusRef.current?.focus();
  }, [showApplied]);

  function selectFile(file: File) {
    setFileError(undefined);
    setPreview(undefined);
    if (!file.name.toLowerCase().endsWith('.xlsx') || !file.size || file.size > maxWorkbookBytes) {
      setFileError('Выберите файл .xlsx размером до 1 МБ.');
      return;
    }
    onPreview(file, (result) => setPreview({ file, result }));
  }

  async function applyPreview() {
    if (!canUpload || stale || !preview?.result.token) return;
    const outcome = await onApply(preview.file, preview.result.token);
    if (outcome === 'applied') {
      setPreview((current) => current === preview ? undefined : current);
    } else if (outcome === 'stale') {
      setPreview((current) => current === preview ? { ...preview, invalidated: true } : current);
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" className="min-h-11 md:min-h-9" variant="outline" disabled={busy || editing} onClick={onDownload}>
          <Download aria-hidden="true" /> Скачать Excel
        </Button>
        {!readOnly ? <>
          <input ref={inputRef} className="sr-only" type="file" aria-label="Файл Excel" tabIndex={-1}
            accept=".xlsx" disabled={!canUpload} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) selectFile(file);
            }} />
          <Button type="button" className="min-h-11 md:min-h-9" variant="outline" disabled={!canUpload} onClick={() => inputRef.current?.click()}>
            <Upload aria-hidden="true" /> Загрузить Excel
          </Button>
        </> : null}
      </div>
      {fileError ? <p role="alert" className="text-sm text-destructive">{fileError}</p> : null}
      {showApplied ? (
        <output ref={statusRef} tabIndex={-1} className="w-fit rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-ring">
          Изменения из Excel применены.
        </output>
      ) : null}
      {preview ? (
        <section aria-labelledby={titleId} className="grid min-w-0 gap-3 rounded-lg border border-[var(--border-color)] bg-muted/30 p-3">
          <div className="grid gap-1">
            <h4 id={titleId} className="text-sm font-semibold">Изменения из Excel</h4>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{preview.file.name}</p>
            <p className="text-sm text-muted-foreground">Сортируйте через заголовки таблицы Excel, чтобы сохранить связь с позициями.</p>
          </div>
          <WorkbookChanges result={preview.result} />
          {stale ? <p className="text-sm text-muted-foreground">Загрузите Excel снова для нового предпросмотра.</p> : null}
          <div className="flex flex-wrap gap-2">
            {preview.result.token ? (
              <Button type="button" className="min-h-11 md:min-h-9" disabled={!canUpload || stale}
                onClick={() => { void applyPreview(); }}>
                Применить изменения
              </Button>
            ) : null}
            <Button type="button" className="min-h-11 md:min-h-9" variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>
              Закрыть предпросмотр
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function WorkbookChanges({ result }: { result: PilotWorkbookPreview }) {
  return (
    <div className="grid min-w-0 gap-3">
      {result.errors.length ? (
        <div role="alert" className="grid gap-1 text-sm text-destructive">
          <p className="font-medium">Исправьте ошибки в Excel и загрузите файл снова.</p>
          <ul className="list-inside list-disc">
            {result.errors.map(({ row, message }) => <li key={row + message}>Строка {row}. {message}</li>)}
          </ul>
        </div>
      ) : null}
      {result.changes.length ? (
        <ul className="max-h-80 divide-y divide-[var(--border-color)] overflow-auto" aria-label="Изменённые позиции">
          {result.changes.map(({ row, before, after }) => (
            <li key={after.id ?? row} className="grid min-w-0 gap-1 py-2 first:pt-0">
              <p className="text-sm font-medium [overflow-wrap:anywhere]">Строка {row} · {before.article || before.name || 'Позиция без названия'}</p>
              <dl className="grid min-w-0 gap-1.5">
                {draftItemFields.filter(({ key }) => before[key] !== after[key]).map(({ key, label }) => (
                  <div key={key} className="grid min-w-0 gap-1 text-sm sm:grid-cols-[minmax(8rem,0.6fr)_minmax(0,1fr)_minmax(0,1fr)]">
                    <dt className="font-medium">{label}</dt>
                    <dd className="text-muted-foreground [overflow-wrap:anywhere]"><span className="text-xs">Было </span>{before[key] ?? '—'}</dd>
                    <dd className="[overflow-wrap:anywhere]"><span className="text-xs text-muted-foreground">Стало </span>{after[key] ?? '—'}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      ) : !result.errors.length ? <output className="text-sm">В файле нет изменений.</output> : null}
      {result.omitted.length ? (
        <details className="min-w-0 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-medium md:min-h-9">Позиций вне Excel: {result.omitted.length}. Они останутся в черновике.</summary>
          <ul className="ml-4 list-disc text-muted-foreground">
            {result.omitted.map((item, index) => (
              <li key={item.id ?? index} className="[overflow-wrap:anywhere]">{[item.article, item.name].filter(Boolean).join(' · ') || 'Позиция без названия'}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
