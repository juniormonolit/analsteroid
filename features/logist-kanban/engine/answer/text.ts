// Текст ответа логиста (MONOLITIKA_BUTTON.md, п. 5.1) — один и тот же в задачу, в сделку и в дело менеджеру.
// Чистая функция: форма показывает его предпросмотром (правится перед отправкой), сервер собирает тот же текст,
// если логист не правил. В тексте — цены МЕНЕДЖЕРА, не закупочные.
//
//   Из сервиса "Ответы" 💜
//
//   Газобетон D400 10 шт по 1 428,57 руб. (14 285,7 руб.)  Поставщик
//   Общая сумма: 14 285,7 руб.
//   Логист: Иван Иванов
//   Форма оплаты: Безнал
//   Доп. информация:
//   <комментарий логиста или «Нет»>
import type { PayForm } from './contract';

/** «1 428,57», «14 285,7» — ru-RU, до 2 знаков, обычный пробел-разделитель (как в примере коллег). */
export function rub(n: number): string {
  return n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(/[  ]/g, ' ');
}

export interface TextRow { name: string; qty: number | null; unit: string | null; managerPrice: number; production: string }

export function rowSum(r: Pick<TextRow, 'qty' | 'managerPrice'>): number {
  return Math.round((r.qty ?? 0) * r.managerPrice * 100) / 100;
}

export function answerText(input: { rows: TextRow[]; logist: string; paymentForm: PayForm; comment: string | null }): string {
  const lines = input.rows.map(r => {
    const qty = r.qty != null && r.qty > 0 ? ` ${rub(r.qty)}${r.unit ? ` ${r.unit}` : ''}` : '';
    const sum = r.qty != null && r.qty > 0 ? ` (${rub(rowSum(r))} руб.)` : '';
    return `${r.name.trim()}${qty} по ${rub(r.managerPrice)} руб.${sum}  ${r.production.trim()}`;
  });
  const total = input.rows.reduce((s, r) => s + rowSum(r), 0);
  return [
    'Из сервиса "Ответы" 💜',
    '',
    ...lines,
    `Общая сумма: ${rub(Math.round(total * 100) / 100)} руб.`,
    `Логист: ${input.logist}`,
    `Форма оплаты: ${input.paymentForm}`,
    'Доп. информация:',
    input.comment?.trim() || 'Нет',
  ].join('\n');
}
