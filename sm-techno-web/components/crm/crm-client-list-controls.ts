import type { CrmWorkspaceClient } from '@/lib/types';

export type CrmSortMode =
  | 'manual'
  | 'name_asc'
  | 'name_desc'
  | 'newest'
  | 'oldest'
  | 'free_first'
  | 'busy_first'
  | 'contact_oldest'
  | 'contact_newest';

export type PresenceFilter = 'all' | 'present' | 'missing';

export type CrmOwnershipFilters = {
  assignment: 'free' | 'assigned' | 'all';
  managerId: string;
  location: string;
};

export const defaultCrmOwnershipFilters: CrmOwnershipFilters = { assignment: 'all', managerId: '', location: '' };

export function countCrmOwnershipFilters(values: CrmOwnershipFilters, defaults = defaultCrmOwnershipFilters) {
  return Number(values.assignment !== defaults.assignment) + Number(Boolean(values.managerId)) + Number(Boolean(values.location));
}

export function crmLocationKey(value?: string | null) {
  return value?.trim().toLocaleLowerCase('ru-RU') ?? '';
}

export function getCrmLocationOptions(names: Iterable<string | null | undefined>) {
  const locations = new Map<string, string>();
  for (const name of names) {
    const key = crmLocationKey(name);
    if (name && key && !locations.has(key)) locations.set(key, name.trim());
  }
  return locations;
}

export type CrmClientListOptions = {
  search?: string;
  syncFilter?: CrmWorkspaceClient['syncStatus'] | 'all';
  phoneFilter?: PresenceFilter;
  emailFilter?: PresenceFilter;
  sortMode?: CrmSortMode;
  ownership?: CrmOwnershipFilters;
  getManagerIds?: (client: CrmWorkspaceClient) => readonly number[];
};

export function getCrmClientLocation({ city, region }: Pick<CrmWorkspaceClient, 'city' | 'region'>): string {
  const town = city.trim();
  const area = region?.trim() ?? '';
  if (!town || !area) return town || area;

  const normalizedTown = town.replace(/^г\.\s*/i, '').toLocaleLowerCase('ru');
  const normalizedArea = area.replace(/^г\.\s*/i, '').toLocaleLowerCase('ru');
  return normalizedTown === normalizedArea ? town : `${town} · ${area}`;
}

function hasValue(value: string) {
  return value.trim().length > 0;
}

function matchesPresenceFilter(value: string, filter: PresenceFilter) {
  if (filter === 'all') return true;
  return filter === 'present' ? hasValue(value) : !hasValue(value);
}

function contactValues(client: CrmWorkspaceClient, key: 'phone' | 'email') {
  return [client[key], ...(client.contacts ?? []).map((contact) => contact[key])]
    .filter(hasValue)
    .join(' ');
}

function displayName(client: CrmWorkspaceClient) {
  return client.documentName || client.name;
}

function createdAtValue(client: CrmWorkspaceClient) {
  const value = Date.parse(client.createdAt);
  return Number.isFinite(value) ? value : 0;
}

const MIN_PHONE_DIGITS = 4;

function digitsOf(value: string) {
  return value.replace(/\D/g, '');
}

/** Российский номер с 8 в начале сравнивается как 7XXXXXXXXXX. */
function normalizePhoneDigits(digits: string) {
  return digits.startsWith('8') ? `7${digits.slice(1)}` : digits;
}

function matchesPhoneDigits(client: CrmWorkspaceClient, needle: string) {
  const query = digitsOf(needle);
  if (query.length < MIN_PHONE_DIGITS) return false;
  const queries = [query, normalizePhoneDigits(query)];
  return [client.phone, ...(client.contacts ?? []).map((contact) => contact.phone)].some((phone) => {
    const digits = normalizePhoneDigits(digitsOf(phone));
    return queries.some((candidate) => digits.includes(candidate));
  });
}

function lastContactValue(client: CrmWorkspaceClient) {
  const value = client.lastContactAt ? Date.parse(client.lastContactAt) : Number.NaN;
  return Number.isFinite(value) ? value : null;
}

export function filterAndSortCrmClients(
  clients: readonly CrmWorkspaceClient[],
  {
    search = '',
    syncFilter = 'all',
    phoneFilter = 'all',
    emailFilter = 'all',
    sortMode = 'manual',
    ownership = defaultCrmOwnershipFilters,
    getManagerIds = (client) => client.workOwners.map((owner) => owner.userId),
  }: CrmClientListOptions = {},
): CrmWorkspaceClient[] {
  const needle = search.trim().toLocaleLowerCase('ru-RU');
  const { assignment, location } = ownership;
  const managerId = ownership.managerId ? Number(ownership.managerId) : null;
  const filtered = clients.filter((client) => {
    if (assignment !== 'all' || managerId !== null) {
      const managers = getManagerIds(client);
      if (assignment === 'free' && managers.length > 0) return false;
      if (assignment === 'assigned' && managers.length === 0) return false;
      if (managerId !== null && !managers.includes(managerId)) return false;
    }
    if (location && location !== crmLocationKey(client.city) && location !== crmLocationKey(client.region)) return false;
    if (syncFilter !== 'all' && client.syncStatus !== syncFilter) return false;
    if (!matchesPresenceFilter(contactValues(client, 'phone'), phoneFilter)) return false;
    if (!matchesPresenceFilter(contactValues(client, 'email'), emailFilter)) return false;
    if (!needle) return true;
    if (matchesPhoneDigits(client, needle)) return true;
    return [
      client.name,
      client.documentName,
      client.fullName,
      client.contactPerson,
      client.inn,
      client.city,
      client.region,
      client.email,
      client.phone,
      ...(client.contacts ?? []).flatMap((contact) => [
        contact.name,
        contact.position,
        contact.email,
        contact.phone,
      ]),
    ]
      .join(' ')
      .toLocaleLowerCase('ru-RU')
      .includes(needle);
  });

  if (sortMode === 'manual') return filtered;

  return filtered
    .map((client, index) => ({ client, index }))
    .sort((left, right) => {
      if (sortMode === 'name_asc' || sortMode === 'name_desc') {
        const comparison = displayName(left.client).localeCompare(
          displayName(right.client),
          'ru',
        );
        return comparison === 0
          ? left.index - right.index
          : sortMode === 'name_asc'
            ? comparison
            : -comparison;
      }

      if (sortMode === 'newest' || sortMode === 'oldest') {
        const comparison =
          createdAtValue(left.client) - createdAtValue(right.client);
        if (comparison !== 0)
          return sortMode === 'newest' ? -comparison : comparison;
        return left.client.id - right.client.id || left.index - right.index;
      }

      if (sortMode === 'contact_oldest' || sortMode === 'contact_newest') {
        // Клиенты без звонков — в начале списка «давно без контакта» и в конце «недавно».
        const leftAt = lastContactValue(left.client);
        const rightAt = lastContactValue(right.client);
        if (leftAt === rightAt) return left.index - right.index;
        if (leftAt === null) return sortMode === 'contact_oldest' ? -1 : 1;
        if (rightAt === null) return sortMode === 'contact_oldest' ? 1 : -1;
        return sortMode === 'contact_oldest' ? leftAt - rightAt : rightAt - leftAt;
      }

      const leftIsBusy = getManagerIds(left.client).length > 0;
      const rightIsBusy = getManagerIds(right.client).length > 0;
      if (leftIsBusy === rightIsBusy) return left.index - right.index;
      if (sortMode === 'free_first') return leftIsBusy ? 1 : -1;
      return leftIsBusy ? -1 : 1;
    })
    .map(({ client }) => client);
}
