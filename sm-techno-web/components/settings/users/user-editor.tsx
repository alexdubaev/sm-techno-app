'use client';

import { LEGACY_COMPANY_ID, type Company } from '@/lib/company-context';
import { appUserRoleLabels, type AppUserRole } from '@/lib/types';
import type { SettingsUser } from './users-settings';
import styles from './users.module.css';

export type UserDraft = {
  username: string;
  fullName: string;
  role: AppUserRole;
  isActive: boolean;
  onecUsername: string;
  appPassword: string;
  confirmPassword: string;
  onecPassword: string;
  managerCompanyAccess: Record<string, boolean>;
};

export function buildUserDraft(user?: SettingsUser | null): UserDraft {
  return {
    username: user?.username ?? '',
    fullName: user?.fullName ?? '',
    role: user?.role ?? 'user',
    isActive: user?.isActive ?? true,
    onecUsername: user?.onecUsername ?? '',
    appPassword: '',
    confirmPassword: '',
    onecPassword: '',
    managerCompanyAccess: user?.managerCompanyAccess ?? {},
  };
}

export function UserEditor({
  draft,
  onChange,
  creating = false,
  self = false,
  disabled = false,
  managerOnly = false,
}: {
  draft: UserDraft;
  onChange: (patch: Partial<UserDraft>) => void;
  creating?: boolean;
  self?: boolean;
  disabled?: boolean;
  managerOnly?: boolean;
}) {
  return (
    <section className={styles.section} aria-labelledby="user-basic-heading">
      <h3 id="user-basic-heading">Основное</h3>
      <div className={styles.fields}>
        <label className={`${styles.field} ${styles.wide}`}>
          ФИО
          <input
            className={styles.input}
            value={draft.fullName}
            autoComplete="name"
            disabled={disabled}
            onChange={(event) => onChange({ fullName: event.target.value })}
          />
        </label>
        {creating ? (
          <label className={styles.field}>
            Логин
            <input
              className={styles.input}
              value={draft.username}
              autoComplete="off"
              required
              disabled={disabled}
              onChange={(event) => onChange({ username: event.target.value })}
            />
          </label>
        ) : null}
        <label className={styles.field}>
          Роль
          <select
            className={styles.input}
            value={draft.role}
            disabled={disabled || self || managerOnly}
            onChange={(event) =>
              onChange({ role: event.target.value as UserDraft['role'] })
            }
          >
            <option value="user">{appUserRoleLabels.user}</option>
            {!managerOnly && <>
              <option value="admin">{appUserRoleLabels.admin}</option>
              <option value="observer">{appUserRoleLabels.observer}</option>
              <option value="supplier">{appUserRoleLabels.supplier}</option>
            </>}
          </select>
        </label>
        {!creating ? (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={draft.isActive}
              disabled={disabled || self}
              onChange={(event) => onChange({ isActive: event.target.checked })}
            />
            Пользователь активен
          </label>
        ) : null}
      </div>
      {draft.role === 'supplier' && <p className={styles.hint}>Назначьте доступ сотрудника в разделе «Компании».</p>}
      {self ? (
        <p className={styles.hint}>
          Вы редактируете свою учётную запись. Роль и активность защищены от
          изменения.
        </p>
      ) : null}
    </section>
  );
}

export function ManagerCompanyEditor({ companies, value, previous, disabled, onChange }: {
  companies: readonly Pick<Company, 'id' | 'name'>[];
  value: Record<string, boolean>;
  previous?: Record<string, boolean>;
  disabled: boolean;
  onChange: (value: Record<string, boolean>) => void;
}) {
  const visible = companies.filter(({ id }) => !previous || Object.hasOwn(previous, id));
  if (!visible.length) return null;
  return (
    <fieldset className={styles.section} disabled={disabled}>
      <legend className={styles.secretLabel}>Доступ менеджера к компаниям</legend>
      <div className={styles.fields}>
        {visible.map(({ id, name }) => (
          <label key={id} className={styles.check}>
            <input type="checkbox" checked={value[id] ?? false}
              onChange={(event) => onChange({ ...value, [id]: event.target.checked })} />
            {name}
          </label>
        ))}
      </div>
      {previous?.[LEGACY_COMPANY_ID] && !value[LEGACY_COMPANY_ID] ? (
        <output className={styles.hint}>
          При сохранении подключённые к СМ ТЕХНО iPhone будут отключены. Их потребуется привязать заново.
        </output>
      ) : null}
    </fieldset>
  );
}

export function CreateUserCredentials({
  draft,
  onChange,
  disabled,
  sharedPasswordLabel = false,
  showOneC = true,
}: {
  draft: UserDraft;
  onChange: (patch: Partial<UserDraft>) => void;
  disabled: boolean;
  sharedPasswordLabel?: boolean;
  showOneC?: boolean;
}) {
  return (
    <>
      <section className={styles.section}>
        <h3>{sharedPasswordLabel ? "Доступ в CRM" : "Доступ в СМ ТЕХНО"}</h3>
        <div className={styles.fields}>
          <label className={styles.field}>
            {sharedPasswordLabel ? "Пароль CRM" : "Пароль СМ ТЕХНО"}
            <input
              className={styles.input}
              type="password"
              autoComplete="new-password"
              required
              value={draft.appPassword}
              disabled={disabled}
              onChange={(event) =>
                onChange({ appPassword: event.target.value })
              }
            />
          </label>
          <label className={styles.field}>
            Повторите пароль
            <input
              className={styles.input}
              type="password"
              autoComplete="new-password"
              required
              value={draft.confirmPassword}
              disabled={disabled}
              onChange={(event) =>
                onChange({ confirmPassword: event.target.value })
              }
            />
          </label>
        </div>
      </section>
      {showOneC && draft.role !== 'supplier' && <section className={styles.section}>
        <h3>Доступ к 1С</h3>
        <p className={styles.hint}>
          Индивидуальная учётная запись сотрудника. Можно заполнить позже.
        </p>
        <div className={styles.fields} style={{ marginTop: 16 }}>
          <label className={styles.field}>
            Логин 1С
            <input
              className={styles.input}
              autoComplete="off"
              value={draft.onecUsername}
              disabled={disabled}
              onChange={(event) =>
                onChange({ onecUsername: event.target.value })
              }
            />
          </label>
          <label className={styles.field}>
            Пароль 1С
            <input
              className={styles.input}
              type="password"
              autoComplete="new-password"
              value={draft.onecPassword}
              disabled={disabled}
              onChange={(event) =>
                onChange({ onecPassword: event.target.value })
              }
            />
          </label>
        </div>
      </section>}
    </>
  );
}
