import { notFound } from 'next/navigation';
import { STAFF_AREAS } from '@/lib/nav';
/**
 * Trainer and admin share one page tree. The first URL segment is the role area: only /trainer and /admin exist, anything
 * else is a 404. Static folders (/student) always win over this segment, so student routes are never affected.
 */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ area: string }> }) {
  const { area } = await params;
  if (!(STAFF_AREAS as readonly string[]).includes(area)) notFound();
  return children;
}
