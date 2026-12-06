'use client';
import { Suspense } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { LoginFlow } from '@/components/LoginFlow';
function Inner() {
  const q = useSearchParams();
  const { area } = useParams<{ area: 'trainer' | 'admin' }>();
  return <LoginFlow mode={area} expired={q.get('expired') === '1'} replaced={q.get('replaced') === '1'} next={q.get('next')} />;
}
export default function Page() { return <Suspense><Inner /></Suspense>; }
