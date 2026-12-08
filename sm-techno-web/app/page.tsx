'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';

export default function HomePage() {
  const { company } = useAuth();
  const router = useRouter();
  useEffect(() => { router.replace(company?.role === 'supplier' ? '/supply' : '/crm'); }, [company?.role, router]);
  return <p>Открываем кабинет…</p>;
}
