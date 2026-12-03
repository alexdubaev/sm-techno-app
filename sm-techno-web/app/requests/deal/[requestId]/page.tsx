import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { RequestDealDestination } from '@/components/requests/request-deal';

export default async function DealPage({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = await params;
  if (!/^[1-9]\d*$/.test(requestId) || !Number.isSafeInteger(Number(requestId))) notFound();

  return <AppShell><RequestDealDestination requestId={Number(requestId)} scope="requests" /></AppShell>;
}
