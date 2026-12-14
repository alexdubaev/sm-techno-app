import { useCallback } from 'react';
import { useAuth } from '@/components/auth-provider';
import { fetchUsers } from '@/lib/api';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';

export function useAccountDirectory() {
  const { isAdmin, companies, companyId } = useAuth();
  // Only platform administrators can edit shared accounts. Other readers
  // must use the active company's directory, even on a bookmarked URL.
  const canManageAccounts = isAdmin && companies?.some(
    (item) => item.id === LEGACY_COMPANY_ID && item.role === 'admin',
  );
  const directoryId = canManageAccounts ? LEGACY_COMPANY_ID : companyId;
  const loadUsers = useCallback(() => fetchUsers(directoryId ?? undefined), [directoryId]);
  return { canManageAccounts, directoryId: directoryId ?? undefined, loadUsers };
}
