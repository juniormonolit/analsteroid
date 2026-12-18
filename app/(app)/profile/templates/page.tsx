import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/session';
import { MyTemplatesPage } from '@/components/templates/MyTemplatesPage';

// ЛК → «Шаблоны» (план 18.12): общая библиотека «Мои шаблоны» с тегами — та же, что открывается из пикера «Шаблоны»
// у полей комментариев в окнах задач. Доступна любому вошедшему: шаблоны — его собственные тексты.
export const metadata = { title: 'Шаблоны — Монолитика' };

export default async function Page() {
  const session = await getSession();
  if (!session) redirect('/login');
  return <MyTemplatesPage />;
}
