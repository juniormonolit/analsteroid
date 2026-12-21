import { NextRequest, NextResponse } from 'next/server';
import { isReadOnlyAllowed, readOnlyForbidden, MUTATING_METHODS } from '@/lib/auth/readOnly';
import { isReadOnlyToken } from '@/lib/auth/readOnlyLookup';

// '/bx' — страницы, встроенные в Битрикс: редирект на /login внутри iframe портала
// показал бы форму входа вместо кабинета, поэтому гейт пропускает их, а сессию
// проверяет сама страница и объясняет причину человеку (app/(embed)/bx/manager).
//
// PWA-ассеты (задача 2764, найдено при добавлении манифеста): без этого
// /manifest.webmanifest и все иконки 307-редиректились на /login для
// неавторизованных — браузер не идёт по редиректу, когда проверяет манифест
// для установки, то есть приложение НИКОГДА не предложило бы «на домашний
// экран», а до логина в лучшем случае даже вкладка была бы без иконки.
//
// /sw.js и /offline.html (задача 2947, тот же класс бага, найденный живьём
// на dev-стенде при проверке этой задачи): service worker регистрируется и
// фетчит офлайн-заглушку ДО какого-либо логина (на /login тоже должен
// работать офлайн-режим) — без паблик-доступа оба 307-редиректились бы на
// /login, ломая ровно ту фичу, ради которой их добавили.
const PUBLIC = [
  '/login', '/api/auth/login', '/invite', '/bot-avatar.png', '/bx',
  '/manifest.webmanifest', '/icon.png', '/favicon.ico', '/apple-icon.png', '/icons',
  '/sw.js', '/offline.html',
  // ТВ-дашборды (задача 07.09): телевизор открывает /tv без всякой сессии —
  // устройство идентифицируется своим токеном и кодом привязки (features/tv).
  // Совпадение — по сегменту пути (см. isPublic), а не по голому префиксу: иначе
  // '/tv' открыл бы наружу и любой будущий '/tv-…' маршрут.
  '/tv',
  // Дашборд «Сегодня по компании» (решение владельца 14.09: «/today открывался без
  // пароля») — та же модель, что у ТВ: страница без сессии, наружу закрыта только от
  // роботов и лимитом на IP (app/api/tv/dashboard).
  '/today',
  // robots.txt обязан отдаваться без сессии (иначе 307 на /login и роботы его не видят).
  '/robots.txt',
  // Воркер MapLibre (public/maplibre, кладётся на сборке): его грузит не страница,
  // а конструктор Worker — редирект на /login он «съедает» молча, и карта остаётся
  // пустой без единой ошибки. Ровно это и случилось 21.09: сам фикс воркера был
  // верным, но файлы отдавались 307, пока их не внесли сюда. Статика без тайн:
  // это код библиотеки, а не данные.
  '/maplibre',
  // MCP-коннектор Claude (задача 22.10): метаданные OAuth читает сервер Claude без сессии.
  // /oauth/authorize проверяет сессию сам и отправляет на /login?next=… — голый редирект
  // гейта потерял бы параметры запроса и вход в коннектор оборвался бы.
  '/.well-known', '/oauth',
  // Робот Битрикса «Исходящий вебхук» на стадиях запроса логисту (S2, 19.11): сессии нет, доступ — секретом
  // в URL, fail-closed (app/api/logist-requests/trigger). API и так проходит гейт, строка — явная пометка.
  '/api/logist-requests/trigger',
];

function isPublic(pathname: string): boolean {
  return PUBLIC.some(p => pathname === p || pathname.startsWith(p + '/') || pathname.startsWith(p + '.'));
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Режим «только чтение» (роль «Маркетолог», lib/auth/readOnly.ts) — ОДНА проверка на все мутирующие /api:
  // proxy в Next 16 работает в Node-рантайме и может спросить БД. Идёт раньше isPublic: белый список
  // read-only сам пропускает вход/вебхуки. Без cookie — не наше дело (роут ответит 401 или у него свой токен).
  if (pathname.startsWith('/api/') && MUTATING_METHODS.has(req.method) && !isReadOnlyAllowed(pathname, req.method)) {
    const token = req.cookies.get('as_session')?.value;
    if (token && await isReadOnlyToken(token)) return readOnlyForbidden();
  }
  if (isPublic(pathname)) return NextResponse.next();
  if (pathname.startsWith('/api/')) return NextResponse.next(); // API handles auth itself

  const session = req.cookies.get('as_session');
  if (!session?.value) {
    // ?next= — вернуть человека туда, куда он шёл (08.12: ссылка «открыть тест» из задачи Битрикса терялась
    // на голом /login). Только путь этого же сайта; /login проверяет next ещё раз и ведёт лишь на «/…».
    const url = new URL('/login', req.url);
    if (pathname !== '/') url.searchParams.set('next', pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  // x-pathname — путь для серверных layout'ов (у них нет usePathname). Нужен settings/layout.tsx:
  // точечный пропуск на /settings/logist-calls без section.settings (21.12). Ставим сами поверх
  // присланного клиентом заголовка — подделать его нельзя.
  const headers = new Headers(req.headers);
  headers.set('x-pathname', pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
