'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { LoginFlow } from '@/components/LoginFlow';
function Inner() {
  const q = useSearchParams();
  return <LoginFlow mode="trainer" expired={q.get('expired') === '1'} next={q.get('next')} />;
}
export default function Page() { return <Suspense><Inner /></Suspense>; }
