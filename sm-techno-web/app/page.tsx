'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';

export default function HomePage() {
  const { isAdmin, isObserver } = useAuth();
  const router = useRouter();
  useEffect(() => { router.replace(isAdmin || isObserver ? '/dashboard' : '/manager'); }, [isAdmin, isObserver, router]);
  return <p>Открываем кабинет…</p>;
}
