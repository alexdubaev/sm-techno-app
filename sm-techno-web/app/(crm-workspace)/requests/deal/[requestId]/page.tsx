import { notFound } from 'next/navigation';
import { RequestDealDestination } from '@/components/requests/request-deal';

export default async function DealPage({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = await params;
  if (!/^[1-9]\d*$/.test(requestId) || !Number.isSafeInteger(Number(requestId))) notFound();

  return <RequestDealDestination requestId={Number(requestId)} scope="requests" />;
}
