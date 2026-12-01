import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ServiceWorkerRegister } from '@/components/pwa/ServiceWorkerRegister';
import { APPLE_SPLASH_LINKS } from '@/lib/pwa/appleSplashScreens';

// PWA-метаданные (задача 2764, «ЛК как мобильное приложение»). Манифест —
// app/manifest.ts (Next сам линкует), иконки — app/apple-icon.png +
// public/icons/*.png (scripts/generate-pwa-icons.mjs). appleWebApp ниже
// рендерит apple-mobile-web-app-status-bar-style/-title и (только!) новый
// НЕпрефиксованный mobile-web-app-capable — проверено живьём на проде
// (curl /login), Next 16.2.9 apple-mobile-web-app-capable САМ не пишет,
// хотя это ровно тот тег, от которого на iOS Safari зависит полноэкранный
// запуск с домашнего экрана (без него на некоторых версиях iOS в
// standalone всё равно остаётся урезанная адресная строка). Дописан руками
// через `other` — не полагаться на то, что появится молча в будущей версии
// Next, тег обязателен явно.
export const metadata: Metadata = {
  title: 'Монолитика',
  description: 'BI-аналитика продаж',
  appleWebApp: {
    capable: true,
    // 'default' — статус-бар остаётся непрозрачным (безопасный выбор: контент
    // не залезает под системные часы/индикаторы). 'black-translucent' дал бы
    // полноэкранный вид, но требует safe-area-padding ВЕЗДЕ в шапке — сейчас
    // env(safe-area-inset-*) применён только в components/ui/Modal.tsx (см.
    // аудит), включать раньше, чем это закрыто — риск обрезанного контента
    // под чёлкой на iPhone.
    statusBarStyle: 'default',
    title: 'Монолитика',
  },
  other: {
    'apple-mobile-web-app-capable': 'yes',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // viewportFit=cover — чтобы работали env(safe-area-inset-*) на iPhone с вырезом
  viewportFit: 'cover',
  // Цвет системной строки состояния/адресной строки браузера — --color-bg светлой и
  // тёмной темы (app/styles/tokens/theme-light.css / theme-dark.css). Выбирается по
  // системной теме устройства, а не по теме приложения: meta задаётся до входа.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F3F6F7' },
    { media: '(prefers-color-scheme: dark)', color: '#141B24' },
  ],
};

// Анти-вспышка темы: читает зеркало localStorage.theme и ставит data-theme НА <html> ДО
// первой отрисовки — обычный inline-script в <head>, выполняется синхронно раньше
// React/гидратации, поэтому нет «моргания» светлым перед перекраской. Работает и на
// /login (неавторизован, но зеркало в localStorage уже могло остаться от предыдущей
// сессии). Тем две — light/dark (lib/theme.ts). Старые значения зеркала ('mono' —
// тёмная, 'classic'/'kulikov' — светлые) переводятся так же, как normalizeTheme();
// импортировать её сюда нельзя — это строка для браузера. Дефолт — 'light'.
// prefers-color-scheme сознательно НЕ используется: у каждого пользователя тема
// сохранена в БД явно, и на чужом устройстве системная тема перекрасила бы экран
// логина, а после входа его перекрасило бы обратно (обоснование — WORKLOG 01.12).
// Второй блок — зимний слой (features/winter/season.ts): data-season ставится до отрисовки,
// иначе шапка/иней появлялись бы после гидрации. Правила — копия seasonEnabled()/normalizePref()
// (импорт сюда невозможен); WinterProvider дальше уточняет и снимает атрибут при необходимости.
const THEME_ANTI_FLASH_SCRIPT = `
try {
  var t = localStorage.getItem('theme');
  document.documentElement.setAttribute('data-theme', t === 'dark' || t === 'mono' ? 'dark' : 'light');
} catch (e) {
  document.documentElement.setAttribute('data-theme', 'light');
}
try {
  var d = new Date(), m = d.getMonth(), f = localStorage.getItem('winter.flag'), p = localStorage.getItem('winter.pref');
  var on = f === 'true' || (f !== 'false' && (m === 11 || (m === 0 && d.getDate() <= 15)));
  if (on && p !== 'off') {
    document.documentElement.setAttribute('data-season', 'winter');
    document.documentElement.setAttribute('data-season-motion', p === 'static' || matchMedia('(prefers-reduced-motion: reduce)').matches || window.self !== window.top ? 'static' : 'full');
  }
} catch (e) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_ANTI_FLASH_SCRIPT }} />
        {/* iOS splash-экраны при запуске установленного приложения (задача
            2947) — Next Metadata API не типизирует apple-touch-startup-image
            (это не appleWebApp-опция), поэтому линкуем явными <link>,
            данные — lib/pwa/appleSplashScreens.ts. */}
        {APPLE_SPLASH_LINKS.map((s) => (
          <link key={s.href} rel="apple-touch-startup-image" href={s.href} media={s.media} />
        ))}
      </head>
      <body>
        <ServiceWorkerRegister />
        {children}
      </body>
    </html>
  );
}
