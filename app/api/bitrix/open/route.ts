import { NextRequest, NextResponse } from 'next/server';
import { bitrixAppHtml } from '@/lib/bitrix/appEntry';
import { bitrixPortalOrigin } from '@/lib/bitrix/appAuth';
import { bitrixAppId, portalAppUrl, safeAppTarget } from '@/lib/bitrix/appLink';

// «Войти через Битрикс» (задача 08.12, тесты менеджеров): уводит в локальное приложение «Монолитики» на
// портале с целевой страницей — там сотрудник опознаётся без пароля и попадает прямо на неё. Кнопка на
// /login и запасная ссылка в задачах, пока ID приложения ещё не известен (lib/bitrix/appLink.ts).
// Без сессии: гейт API пропускает, а сам маршрут никого не авторизует — только перенаправляет на НАШ портал
// (адрес из окружения), путь — из белого списка.

export async function GET(req: NextRequest) {
  const to = safeAppTarget(req.nextUrl.searchParams.get('to'));   // не из белого списка — просто кабинет
  const url = portalAppUrl(bitrixPortalOrigin(), await bitrixAppId(), to);
  if (url) return NextResponse.redirect(url);
  return bitrixAppHtml(to?.startsWith('/profile/tests')
    ? '<p>Откройте «Монолитику» из левого меню Битрикса,<br>затем в кабинете — раздел «Тесты».</p>'
    : '<p>Откройте «Монолитику» из левого меню Битрикса — вход без пароля.</p>');
}
