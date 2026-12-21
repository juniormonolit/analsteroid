import { redirect } from 'next/navigation';

// Старый адрес «Звонков логистов» (21.12, пункт «Ещё»). Страница переехала в «Настройки»
// (правка владельца того же дня) — редирект, чтобы старые ссылки и закладки не 404.
export default function Page() {
  redirect('/settings/logist-calls');
}
