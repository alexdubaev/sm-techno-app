'use client';

import { useState, type SubmitEvent } from 'react';
import { SettingsFeedback } from '@/components/settings/shared/settings-feedback';
import { requestJsonWithInit } from '@/lib/api';
import type { Company } from '@/lib/company-context';
import { fieldClass, sellerFields, type SellerFields } from './company-fields';

type Preview = { requisites: SellerFields; missingFields: (keyof SellerFields)[]; warnings: string[] };

export function CreateCompany({ onCreated, onCancel }: { onCreated: (company: Company) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [operationKey] = useState(() => Array.from(
    crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0'),
  ).join(''));
  const [pending, setPending] = useState<'preview' | 'create' | null>(null);
  const [error, setError] = useState('');

  const extract = async () => {
    if (!file) return;
    setPending('preview');
    setError('');
    const body = new FormData();
    body.set('file', file);
    try {
      setPreview(await requestJsonWithInit<Preview>('/api/companies/seller-preview',
        { method: 'POST', body }, 'Не удалось распознать реквизиты.', { timeoutMs: 360_000 }));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось распознать реквизиты.');
    } finally {
      setPending(null);
    }
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !preview) return;
    setPending('create');
    setError('');
    let company: Company;
    try {
      company = await requestJsonWithInit<Company>('/api/companies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), operationKey, requisites: preview.requisites }),
      }, 'Не удалось создать компанию.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось создать компанию.');
      setPending(null);
      return;
    }
    onCreated(company);
  };

  return (
    <form className="space-y-5" onSubmit={(event) => void submit(event)} aria-label="Добавить компанию">
      <h2 className="text-xl font-semibold">Добавить компанию</h2>
      <fieldset disabled={Boolean(pending)} className="space-y-5">
        <label className="grid gap-1 text-sm font-medium">
          Название компании
          <input className={fieldClass} value={name} onChange={(event) => setName(event.target.value)} required maxLength={160} />
        </label>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <label className="grid min-w-0 gap-1 text-sm font-medium">
            Карточка организации
            <input
              className={`${fieldClass} py-2 file:mr-2 file:cursor-pointer`}
              type="file"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setPreview(null);
                setError('');
              }}
            />
          </label>
          <button type="button" className="app-action-button app-action-button--secondary min-h-11" disabled={!file || preview !== null} onClick={() => void extract()}>
            {pending === 'preview' ? 'Распознаём…' : 'Распознать реквизиты'}
          </button>
        </div>
        {!preview && <p className="text-sm text-[var(--text-secondary)]">PDF, Word, Excel или читаемый снимок. Максимум 25 МБ.</p>}
        <SettingsFeedback tone="error" message={error} />
        {preview && (
          <section aria-labelledby="seller-review-title" className="space-y-4 border-t border-[var(--border-color)] pt-5">
            <h3 id="seller-review-title" className="text-lg font-semibold">Проверьте реквизиты продавца</h3>
            <SettingsFeedback message={preview.warnings.length > 0 ? preview.warnings.join(' ') : undefined} />
            {preview.missingFields.some((key) => !preview.requisites[key]?.trim()) && (
              <p className="text-sm text-[var(--text-secondary)]">
                Нет в результате распознавания: {preview.missingFields
                  .filter((key) => !preview.requisites[key]?.trim())
                  .map((key) => sellerFields[key]).join(', ')}.
              </p>
            )}
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              {Object.entries(sellerFields).map(([field, label]) => {
                const key = field as keyof SellerFields;
                const required = key === 'document_name' || key === 'inn';
                return (
                  <label key={field} className={`grid min-w-0 gap-1 text-sm font-medium ${key === 'document_name' || key.endsWith('address') ? 'sm:col-span-2' : ''}`}>
                    {label}{required ? ' *' : ''}
                    <input
                      className={fieldClass}
                      required={required}
                      maxLength={4000}
                      value={preview.requisites[key] ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setPreview((current) => current && ({ ...current, requisites: { ...current.requisites, [key]: value } }));
                      }}
                    />
                  </label>
                );
              })}
            </div>
          </section>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="app-action-button min-h-11" disabled={!preview || !name.trim()}>
            {pending === 'create' ? 'Создаём…' : 'Подтвердить реквизиты и создать'}
          </button>
          <button type="button" className="app-action-button app-action-button--secondary min-h-11" onClick={onCancel}>Отмена</button>
        </div>
      </fieldset>
    </form>
  );
}
