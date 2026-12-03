import Link from 'next/link';
import { getActiveCompanyId, withCompanyContext } from '@/lib/company-context';

export function NewClientRequestLink({ clientId, className }: { clientId: number; className: string }) {
  const companyId = getActiveCompanyId();
  if (!companyId) return null;
  return <Link href={withCompanyContext(`/requests?client=${clientId}`, companyId)} className={className}>Новая заявка</Link>;
}
