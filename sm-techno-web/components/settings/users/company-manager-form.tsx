'use client';

import { useRef, useState, type SubmitEvent } from 'react';
import { SettingsFeedback } from '@/components/settings/shared/settings-feedback';
import { createAppUser } from '@/lib/api';
import { LEGACY_COMPANY_ID, type Company } from '@/lib/company-context';
import { buildUserDraft, CreateUserCredentials, UserEditor, type UserDraft } from './user-editor';
import styles from './users.module.css';

export function CompanyManagerForm({ company, onCreated, onCancel }: {
  company: Pick<Company, 'id' | 'name'>;
  onCreated: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(buildUserDraft);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const update = (patch: Partial<UserDraft>) => setDraft((current) => ({ ...current, ...patch }));

  async function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (!draft.username.trim() || !draft.appPassword.trim()) {
      setError('Укажите логин и пароль CRM.');
      return;
    }
    if (draft.appPassword.length < 6 || draft.appPassword !== draft.confirmPassword) {
      setError(draft.appPassword.length < 6
        ? 'Пароль CRM должен содержать не менее 6 символов.'
        : 'Пароли не совпадают.');
      return;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      // The platform account and its selected company access are created atomically.
      await createAppUser({
        username: draft.username.trim(),
        fullName: draft.fullName.trim(),
        role: 'user',
        password: draft.appPassword,
        appPassword: draft.appPassword,
        onecUsername: '',
        onecPassword: '',
        managerCompanyAccess: { [company.id]: true },
      }, LEGACY_COMPANY_ID);
      onCreated();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось создать пользователя.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <form className={`${styles.root} ${styles.card}`} aria-label="Создание пользователя" onSubmit={(event) => void create(event)}>
      <div className={styles.detailHeader}>
        <div>
          <h3 className="font-semibold">Новый пользователь</h3>
          <p>Менеджер компании {company.name}</p>
        </div>
      </div>
      <SettingsFeedback tone="error" message={error} />
      <UserEditor creating draft={draft} disabled={saving} managerOnly onChange={update} />
      <CreateUserCredentials draft={draft} disabled={saving} sharedPasswordLabel showOneC={false} onChange={update} />
      <div className={styles.footer}>
        <button className={styles.button} data-app-action="secondary" type="button" disabled={saving} onClick={onCancel}>Отмена</button>
        <button className={styles.primary} data-app-action="primary" type="submit" disabled={saving}>
          {saving ? 'Создаём…' : 'Создать пользователя'}
        </button>
      </div>
    </form>
  );
}
