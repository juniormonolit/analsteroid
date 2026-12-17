import { getSession } from '@/lib/auth/session';
import { SalesReportsIndex } from '@/features/reports/ui/SalesReportsIndex';

// /sales — страница со списком отчётов (встреча владельца 17.12: «Продажи» в меню открывает список одним
// нажатием). Гейт section.sales — в layout.tsx раздела.
export default async function SalesIndexPage() {
  const session = await getSession();
  return <SalesReportsIndex login={session?.login ?? ''} />;
}
