import Link from 'next/link';
import { getActiveCompanyId, withCompanyContext } from '@/lib/company-context';

// Из карточки клиента: создание с подставленным клиентом; после создания и по «Отмена» возврат в карточку (from=client).
export function NewClientRequestLink({ clientId, className }: { clientId: number; className: string }) {
  const companyId = getActiveCompanyId();
  if (!companyId) return null;
  return <Link href={withCompanyContext(`/requests?client=${clientId}&new=1&from=client`, companyId)} className={className}>Новая заявка</Link>;
}
