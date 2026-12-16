import { callAsUserDetailed, UserCallUnsure, type UserCallFailure } from './userTokens';

// Правка своего сообщения в Битриксе — только ТОКЕНОМ автора (Битрикс даёт править лишь автору; вебхук владельца
// портала чужое не исправит, а подменять автора служебной учёткой нельзя). Общая для всех лент Монолитики,
// где сообщение живёт в Битриксе: чат задачи больших чеков, чат задачи по сделке в Задачнике и т.п.
// Раньше любой отказ давал одну длинную фразу «нет доступа к чатам, истёк вход … или сообщение не ваше» —
// Осипов (02.12) не понял, что делать. Теперь причина своя на каждый случай.

export type EditOutcome = { ok: true } | { ok: false; status: number; message: string };

import { OPEN_FROM_BITRIX } from './openFromBitrix';
export { OPEN_FROM_BITRIX };

/** Человеческий текст для отказа callAsUserDetailed. action — «исправить сообщение», «отправить» и т.п. */
export function userCallFailureText(f: UserCallFailure, action = 'исправить сообщение'): { status: number; message: string } {
  if (f.reason === 'no_token') {
    // «а он устарел» (до 16.12) — неправда для тех, кто входит паролем и ни разу не открывал Монолитику из Битрикса.
    return { status: 403, message: `Чтобы ${action} от вашего имени, Монолитике нужен ваш вход в Битрикс: его нет или он истёк (Монолитику давно не открывали из Битрикса). ${OPEN_FROM_BITRIX}.` };
  }
  if (f.reason === 'no_portal') return { status: 500, message: 'На сервере не настроен адрес портала Битрикса — сообщите администратору' };
  const code = f.error;
  const hint =
    code === 'insufficient_scope' ? 'у приложения Монолитики в Битриксе нет прав на чаты (scope im) — сообщите администратору'
    : /ACCESS|PERMISSION|AUTHOR/i.test(code) ? 'Битрикс считает, что сообщение не ваше или его уже нельзя править'
    : /NOT_FOUND|MESSAGE_ID/i.test(code) ? 'сообщение не найдено — возможно, его удалили'
    : code === 'result=false' ? 'Битрикс ответил отказом без объяснения — сообщение не ваше или его уже нельзя править'
    : '';
  const desc = f.description && f.description !== code ? ` (${f.description})` : '';
  return { status: 403, message: `Битрикс не дал ${action}${hint ? `: ${hint}` : ''}. Код ошибки Битрикса: ${code}${desc}` };
}

/** im.message.update от имени автора. Таймаут — «проверьте», запрос мог пройти. */
export async function updateImMessageAsAuthor(authorBitrixId: string, messageId: number, text: string): Promise<EditOutcome> {
  try {
    const r = await callAsUserDetailed(authorBitrixId, 'im.message.update', { MESSAGE_ID: messageId, MESSAGE: text.slice(0, 6000) });
    if (r.ok) return { ok: true };
    return { ok: false, ...userCallFailureText(r) };
  } catch (e) {
    if (e instanceof UserCallUnsure) return { ok: false, status: 504, message: 'Битрикс не ответил вовремя — обновите карточку и проверьте сообщение' };
    throw e;
  }
}
