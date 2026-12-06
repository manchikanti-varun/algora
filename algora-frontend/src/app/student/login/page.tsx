'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { LoginFlow } from '@/components/LoginFlow';
function Inner() {
  const q = useSearchParams();
  return <LoginFlow mode="student" expired={q.get('expired') === '1'} replaced={q.get('replaced') === '1'} next={q.get('next')} />;
}
export default function Page() { return <Suspense><Inner /></Suspense>; }
