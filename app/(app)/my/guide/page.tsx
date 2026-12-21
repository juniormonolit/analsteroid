import { GuidePage } from '@/features/repeat-kanban/guide/GuidePage';
import { GUIDE } from '@/features/my-tasks/guide/content';

// «Как работать?» раздела «Мои задачи». Доступ — как у раздела (layout: section.my_tasks).
export const metadata = {
  title: 'Как работать с «Моими задачами» — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

export default function Page() {
  return <GuidePage guide={GUIDE} backHref="/my" />;
}
