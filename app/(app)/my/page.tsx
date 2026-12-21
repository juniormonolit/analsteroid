import { Suspense } from 'react';
import { getSession } from '@/lib/auth/session';
import { getSessionScope } from '@/lib/org/sessionScope';
import { hasDeptView } from '@/features/my-tasks/engine/focus';
import { MyTasksPage } from '@/features/my-tasks/ui/MyTasksPage';

export const metadata = {
  title: 'Мои задачи — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

export default async function Page() {
  // Гейт раздела — в layout.tsx; здесь — есть ли у смотрящего вкладка «Отдел» (зона шире себя). API проверяет сам.
  const session = (await getSession())!;
  const scope = await getSessionScope(session);
  const me = session.bitrixUserId ?? null;
  return (
    <Suspense fallback={null}>
      <MyTasksPage canDept={hasDeptView(scope, me)} hasBitrixId={!!me} />
    </Suspense>
  );
}
