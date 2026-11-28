import { notFound, redirect } from 'next/navigation';
import { Inbox } from '@/components/moku/dm/inbox';
import { NotesRow } from '@/components/moku/notes-row';
import { getUser } from '@/lib/moku/server/auth';

export const dynamic = 'force-dynamic';

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ to?: string | string[] }> }) {
  if (process.env.DM_ENABLED !== 'true') notFound();
  const user = await getUser();
  if (!user) redirect('/auth/login');
  const { to } = await searchParams;
  const recipient = typeof to === 'string' && /^[a-z0-9_]{3,24}$/.test(to) ? to : undefined;

  return (
    <>
      <header className="moku-page-head"><h1>Inbox</h1></header>
      <NotesRow />
      <Inbox key={user.id} accountId={user.id} recipient={recipient} />
    </>
  );
}
