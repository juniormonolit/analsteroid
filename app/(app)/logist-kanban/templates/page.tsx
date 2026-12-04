import { TemplatesManager } from '@/features/logist-kanban/ui/templates/TemplatesManager';

// «Шаблоны ответов» логистов (спека v2, п.4; сессия «Шаблоны»). Доступ к разделу — layout родителя;
// права на общие/личные шаблоны проверяет API (logistScope → engine/templates/access.ts).
export const metadata = {
  title: 'Шаблоны ответов логистов — Монолитика',
  robots: { index: false, follow: false, nocache: true },
};

export default function Page() {
  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <TemplatesManager />
    </div>
  );
}
