import { redirect } from 'next/navigation';
/** Legacy destination: report downloads now live inside Analytics & Reports. */
export default async function Page({ params }: { params: Promise<{ area: string }> }) {
  const { area } = await params;
  redirect(`/${area}/analytics`);
}
