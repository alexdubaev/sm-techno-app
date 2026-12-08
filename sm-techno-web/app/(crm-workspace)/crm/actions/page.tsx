import { redirect } from 'next/navigation';

type Search = Record<string, string | string[] | undefined>;

export default async function CrmActionsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const params = new URLSearchParams({ queue: 'all' });
  for (const key of ['bucket', 'responsible', 'stuck', 'companyId']) {
    const value = search[key];
    if (typeof value === 'string') params.set(key, value);
  }
  redirect(`/crm?${params.toString()}`);
}
