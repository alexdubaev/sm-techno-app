export const sellerFields = {
  document_name: 'Наименование для документов',
  full_name: 'Полное наименование',
  inn: 'ИНН',
  kpp: 'КПП',
  ogrn: 'ОГРН',
  legal_address: 'Юридический адрес',
  actual_address: 'Фактический адрес',
  bank_name: 'Банк',
  bank_bik: 'БИК',
  bank_account: 'Расчётный счёт',
  correspondent_account: 'Корреспондентский счёт',
  signer_position: 'Должность подписанта',
  signer_position_genitive: 'Должность в родительном падеже',
  signer_name: 'ФИО подписанта',
  signer_name_genitive: 'ФИО в родительном падеже',
  signer_short_name: 'Фамилия и инициалы',
  signer_basis: 'Основание полномочий',
  contact_person: 'Контактное лицо',
  email: 'Электронная почта',
  phone: 'Телефон',
};

export type SellerFields = Partial<Record<keyof typeof sellerFields, string | null>>;
export const fieldClass = 'min-h-11 w-full min-w-0 rounded-xl border border-[var(--border-color)] bg-transparent px-3 text-sm text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-yellow)]';
