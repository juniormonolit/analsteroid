'use client';
// «Сделка» на вкладке «Работа» (собрание 30.11, ТЗ п.4: Осипов уходит в Битрикс «поковыряться» — задача, чтобы из
// карточки вообще не нужно было выходить). Ключевые поля сделки: стадия, сумма, ответственный, контакт и телефон,
// адрес, дата поставки, цель, комментарий. Данные — details.dealCard (свежий crm.deal.get, engine/taskDetails.ts).
// «Открыть в Битриксе» — маленькой ссылкой у заголовка, не основной путь.
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { BigDealCard } from '../engine/taskDetails';
import type { BigDealInfo } from '../engine/types';
import { fmtDT, money } from './format';
import { BxLink, Section } from './TaskDrawerShared';
import { NextActivityLine, nextActivityView } from './NextActivity';

const mskDay = (iso: string) => new Date(Date.parse(iso) + 3 * 3600_000).toISOString().slice(0, 10);
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' });

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <dt className="text-[11.5px] text-[var(--color-text-muted)]">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function DealSection({ deal, info, clientUrl, phoneSlot, hideCreated = false }: {
  /** Без «Создана» (повторка, собрание 07.12 п. 9: Осипов — «„создана“ — такого мне не надо»). */
  hideCreated?: boolean;
  deal: BigDealCard; info: BigDealInfo;
  clientUrl: string | null;
  /** Телефон с «позвонить / скопировать» — тот же, что в шапке (TaskDrawer.PhoneLink). */
  phoneSlot?: React.ReactNode;
}) {
  const [cOpen, setCOpen] = useState(false);
  const days = deal.deliveryAt ? Math.round((Date.parse(`${mskDay(deal.deliveryAt)}T00:00:00Z`) - Date.parse(`${mskDay(new Date().toISOString())}T00:00:00Z`)) / 86_400_000) : null;
  const deliveryWarn = days != null && days <= 1 && !info.closed;
  const client = [deal.contactName, deal.company].filter(Boolean).join(' · ');
  const longComment = (deal.comment?.length ?? 0) > 220 || (deal.comment?.split('\n').length ?? 0) > 4;
  return (
    <Section title="Сделка" extra={<BxLink href={info.url} title="Сделка в Битриксе — если нужного поля здесь нет">Открыть в Битриксе</BxLink>}>
      <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
        <Field label="Стадия">
          <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: info.stageColor ?? 'var(--color-text-muted)' }} aria-hidden />
            <b className="font-medium">{info.stageName}</b>
            {deal.stageAt && <span className="text-[12px] text-[var(--color-text-muted)]">с {fmtDT(deal.stageAt)}</span>}
          </span>
        </Field>
        <Field label="Сумма"><b className="font-semibold tabular-nums">{money(deal.amount ?? info.amount)}</b></Field>
        <Field label="Ответственный">{info.assigned?.name ?? '—'}</Field>
        <Field label="Клиент">
          {client ? (clientUrl ? <a href={clientUrl} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline">{client} ↗</a> : client) : '—'}
        </Field>
        {deal.phone && phoneSlot && <Field label="Телефон">{phoneSlot}</Field>}
        <Field label={deal.pickup ? 'Получение' : 'Адрес'} wide>{deal.pickup ? 'Самовывоз' : deal.address ?? '—'}</Field>
        <Field label="Дата поставки">
          {deal.deliveryAt ? (
            <span className={deliveryWarn ? 'font-semibold text-[var(--color-warning)]' : ''}>
              {fmtDate(deal.deliveryAt)}{deliveryWarn && <span className="ml-1 text-[11px] font-normal">· {days! < 0 ? 'прошла' : days === 0 ? 'сегодня' : 'завтра'}</span>}
            </span>
          ) : '—'}
        </Field>
        {/* «Дело на» (Попов 07.12; повторка — собрание 07.12, п. 9). */}
        {nextActivityView(info) && (
          <Field label="Дело на" wide><NextActivityLine deal={info} label={false} /></Field>
        )}
        {deal.purpose && <Field label="Для каких целей">{deal.purpose}</Field>}
        {deal.createdAt && !hideCreated && <Field label="Создана">{fmtDT(deal.createdAt)}</Field>}
        {deal.lastActivityAt && <Field label="Последняя активность">{fmtDT(deal.lastActivityAt)}</Field>}
        {deal.comment && (
          <Field label="Комментарий" wide>
            <p className={`whitespace-pre-wrap ${longComment && !cOpen ? 'line-clamp-4' : ''}`}>{deal.comment}</p>
            {longComment && (
              <button type="button" onClick={() => setCOpen(!cOpen)} aria-expanded={cOpen}
                className="inline-flex min-h-11 items-center gap-1 text-[12.5px] text-[var(--color-accent)] sm:min-h-8">
                <ChevronDown size={13} className={`transition-transform ${cOpen ? 'rotate-180' : ''}`} aria-hidden />{cOpen ? 'Свернуть' : 'Весь комментарий'}
              </button>
            )}
          </Field>
        )}
      </dl>
    </Section>
  );
}
