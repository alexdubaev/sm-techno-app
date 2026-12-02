import type { CrmWorkspaceClient } from '@/lib/types';
import { getSafeMailtoHref } from '@/components/crm/mobile/mobile-crm-utils';

export function getCrmClientEmail(client: Pick<CrmWorkspaceClient, 'email' | 'contacts'>, preferred?: string) {
  return [preferred, client.email, ...(client.contacts ?? []).map((contact) => contact.email)]
    .find((email) => email && getSafeMailtoHref(email)) ?? '';
}

type PhoneContact = { phone: string; name: string };
export type CrmPhone = { key: string; number: string; name: string; href: string };

export function getCrmClientPhones(
  client: Pick<CrmWorkspaceClient, 'contactPerson' | 'phone' | 'contacts'>,
  preferred?: PhoneContact | null,
): CrmPhone[] {
  const sources = [...(preferred ? [preferred] : []), ...(client.contacts ?? []),
    { phone: client.phone, name: client.contactPerson }];
  const phones = new Map<string, CrmPhone>();
  for (const { phone, name } of sources) {
    for (const value of phone.split(/[;,/\r\n]+/)) {
      const number = value.trim();
      if (!/^\+?[0-9() .\t\u00a0\u202f-]+$/.test(number)) continue;
      const digits = number.replace(/[^0-9]/g, '');
      if (digits.length < 3 || digits.length > 15) continue;
      const key = !number.startsWith('+') && /^8[0-9]{10}$/.test(digits) ? '7' + digits.slice(1) : digits;
      if (phones.has(key)) continue;
      const international = number.startsWith('+') || /^7[0-9]{10}$/.test(key);
      phones.set(key, { key, number, name, href: 'tel:' + (international ? '+' : '') + key });
    }
  }
  return [...phones.values()];
}
