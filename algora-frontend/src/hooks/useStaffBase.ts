'use client';
import { useParams } from 'next/navigation';
/** URL prefix of the management area being viewed: "/trainer" or "/admin". Prepend it to every in-area link. */
export function useStaffBase(): string {
  const { area } = useParams<{ area?: string }>();
  return area === 'admin' ? '/admin' : '/trainer';
}
