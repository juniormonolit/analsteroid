import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { canEditKcGoodsMap } from '@/lib/reports/kcGoodsAccess';

// «Товары КЦ: соответствия» (задача владельца 09.12, миграция 325): пункт «Ещё», админ ИЛИ явное право роли.
export default async function KcGoodsMapLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!canEditKcGoodsMap(session)) {
    return <AccessDenied reason="«Товары КЦ: соответствия» — какие группы товаров считаются товаром категории КЦ (метрика «Товары КЦ в сделке»). Доступ выдаёт администратор в «Настройки → Матрица прав»." />;
  }
  return <>{children}</>;
}
