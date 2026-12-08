import { NextRequest, NextResponse } from 'next/server';
import { createSession, SESSION_COOKIE, SESSION_TTL_DAYS } from '@/lib/auth/session';
import { consumeHandoff } from '@/lib/bitrix/handoff';
import { getPublicOrigin } from '@/lib/http/publicOrigin';
import { safeAppTarget } from '@/lib/bitrix/appTarget';

// Вход по одноразовому ключу из приложения Битрикса (инцидент 21.09).
// Открывается В ОБЫЧНОЙ ВКЛАДКЕ, то есть в первостороннем контексте: здесь
// cookie ставится как при обычном входе (Lax) и работает в любом браузере,
// включая те, что режут третьесторонние cookie внутри iframe портала.
//
// Ключ одноразовый и живёт 10 минут (lib/bitrix/handoff.ts). Личность берётся
// ТОЛЬКО из него — никаких id из URL.

export async function GET(req: NextRequest) {
  // За Caddy req.nextUrl.origin — это bind-адрес процесса (https://0.0.0.0:8100),
  // и редирект уводил бы браузер в никуда. Реальный домен — из X-Forwarded-*.
  const origin = getPublicOrigin(req);
  const token = req.nextUrl.searchParams.get('t') ?? '';
  const userId = await consumeHandoff(token);
  if (!userId) {
    // Ключ просрочен или уже использован — отправляем человека на обычный вход,
    // а не показываем тупик. Из Битрикса он всегда может открыть приложение заново.
    return NextResponse.redirect(new URL('/login?from=bitrix', origin));
  }

  const session = await createSession(userId, { via: 'bitrix_handoff' });
  // Куда вести после входа — только из белого списка (никаких произвольных адресов из URL).
  const TARGETS: Record<string, string> = { 'repeat-kanban': '/repeat-kanban', 'big-deals-kanban': '/big-deals-kanban', 'logist-kanban': '/logist-kanban' };
  // Вкладка сделки «Запросы логисту» — та же встроенная страница, но в обычной вкладке; id сделки — только цифры.
  const to = req.nextUrl.searchParams.get('to') ?? '';
  const deal = req.nextUrl.searchParams.get('deal') ?? '';
  // Путь страницы (тест из задачи Битрикса, 08.12) — тоже только из белого списка lib/bitrix/appLink.ts.
  const dest = to === 'deal-requests' && /^\d{1,12}$/.test(deal) ? `/bx/deal-requests?deal=${deal}` : TARGETS[to] ?? safeAppTarget(to) ?? '/profile';
  const res = NextResponse.redirect(new URL(dest, origin));
  res.cookies.set(SESSION_COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',                       // первосторонний контекст — как обычный /login
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
    path: '/',
  });
  return res;
}
