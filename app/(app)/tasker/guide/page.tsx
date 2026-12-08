import { GuidePage } from '@/features/repeat-kanban/guide/GuidePage';
import { GUIDE } from '@/features/tasker/guide/content';

// «Как работать?» Задачника (ТЗ 08.12 «единый канбан», этап 2). Доступ — как у раздела (layout: section.tasker).
export const metadata = {
  title: 'Как работать с Задачником — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

export default function Page() {
  return <GuidePage guide={GUIDE} backHref="/tasker" />;
}
