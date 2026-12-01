// Регистрация imbot-команды «meeting_poll» у бота «Аналитик» — кнопки опроса после планёрки (ТЗ Задачника 30.11 п.8).
// KEYBOARD-кнопки работают ТОЛЬКО с зарегистрированной командой (спайк 20.07: bind_deal, id 12; 02.08: advice_error/useful,
// id 15/14 — нужен явный EVENT_COMMAND_ADD с URL обработчика, без него Битрикс отвечает EVENT_COMMAND_ADD_ERROR).
// Один раз, на сервере с секретами бота:
//   set -a; . ./secrets.env; set +a; node scripts/register-meeting-poll-command.mjs
// Повторный запуск безопасен: если команда уже есть — Битрикс вернёт ошибку дубликата, ничего не сломается.
const webhook = (process.env.BITRIX_BOT_WEBHOOK_URL || '').replace(/\/+$/, '');
const botId = process.env.BITRIX_BOT_ID;
const clientId = process.env.BITRIX_BOT_CLIENT_ID;
const base = (process.env.APP_BASE_URL || 'https://monolitika.mlt-it.ru').replace(/\/+$/, '');
if (!webhook || !botId || !clientId) {
  console.error('Нужны BITRIX_BOT_WEBHOOK_URL, BITRIX_BOT_ID, BITRIX_BOT_CLIENT_ID');
  process.exit(1);
}
const res = await fetch(`${webhook}/imbot.command.register.json`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    BOT_ID: Number(botId),
    CLIENT_ID: clientId,
    COMMAND: 'meeting_poll',
    COMMON: 'N',
    HIDDEN: 'Y',
    EXTRANET_SUPPORT: 'N',
    LANG: [{ LANGUAGE_ID: 'ru', TITLE: 'Ответ на опрос после собрания', PARAMS: '' }],
    EVENT_COMMAND_ADD: `${base}/api/bitrix/events`,
  }),
});
const body = await res.json().catch(() => null);
console.log(JSON.stringify(body));
if (!res.ok || body?.error) process.exit(1);
