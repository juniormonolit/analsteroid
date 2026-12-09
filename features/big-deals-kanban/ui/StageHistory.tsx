'use client';
// Стадия сделки в шапке карточки задачи + история стадий по нажатию (Осипов 24.11: «надо бы дату изменения этапа
// сделки, и при нажатии чтоб открывалось красиво история по стадиям с датами»).
// Рядом со стадией — с какого числа сделка в ней и сколько дней; нажатие — поповер с лентой стадий:
// дата перехода, сколько дней сделка простояла в каждой, переносы между воронками. Данные — GET …/task/{id}/stages.
// Смена стадии (Попов 07.12: «добавь возможность менять стадии сделки из карточки») — в том же поповере, над историей:
// стадии воронки сделки, текущая отмечена, финальные (выиграна/проиграна) — только в Битриксе. Только в окне больших
// (передан onChanged); повторка показывает одну историю. Запись — действие deal_stage токеном нажавшего.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Loader2, Lock } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import type { BigDealInfo, BigDealStageOptions, BigStageStep, BigTaskCard } from '../engine/types';
import { fmtDT } from './format';
import { postBigAction } from './TaskDrawerShared';

const DAY = 86_400_000;
/** Читаемый текст поверх цвета стадии Битрикса (там и светлые, и тёмные заливки). */
export function onColor(hex: string): string {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#1f1f1f' : '#ffffff';
}
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' });
/** «5 дн.», «3 ч», «меньше часа». */
function span(ms: number): string {
  if (ms >= DAY) return `${Math.floor(ms / DAY)} дн.`;
  const h = Math.floor(ms / 3600_000);
  return h >= 1 ? `${h} ч` : 'меньше часа';
}

function mockSteps(deal: BigDealInfo): BigStageStep[] {
  const now = Date.now();
  const s = (d: number, name: string, color: string | null, kind: BigStageStep['kind'] = 'moved'): BigStageStep =>
    ({ at: new Date(now - d * DAY).toISOString(), stageId: name, name, color, kind, semantic: null });
  return [s(9, 'Новая', '#39a8ef', 'created'), s(8, 'Квалификация', '#2fc6f6', 'funnel'), s(6, 'Отправил КП', '#55d0e0'),
    { ...s(2, deal.stageName || 'Текущая', deal.stageColor ?? null) }];
}

function mockChange(deal: BigDealInfo): BigDealStageOptions {
  const st = (id: string, name: string, color: string, semantic: 'won' | 'lost' | null = null) => ({ id, name, color, semantic });
  return {
    dealId: deal.id, current: deal.stageId, canChange: true, reason: null,
    stages: [st('C1:NEW', 'Новая', '#39a8ef'), st('C1:1', 'Отправил счет и договор (Бронь)', '#0072BC'), st('FINAL_INVOICE', 'Созвонился и озвучил цены (ЧЛ)', '#FEAD99'),
      st('C1:2', 'Подтверждённая бронь', '#2fc6f6'), st('C1:WON', 'Сделка успешна', '#7bd500', 'won'), st('C1:LOSE', 'Сделка провалена', '#ff5752', 'lost')],
  };
}

/** История стадий сделки задачи — один кэш на чип в шапке и ленту в окне (Задачник, 09.12): открыли поповер после
 *  ленты — второй раз в Битрикс не ходим. enabled: false — грузит только refetch (поповер по открытию). */
export function useStageSteps({ deal, taskId, mock = false, stagesUrl, enabled }: {
  deal: BigDealInfo; taskId: number; mock?: boolean; stagesUrl?: string; enabled: boolean;
}) {
  return useQuery<{ steps: BigStageStep[]; change?: BigDealStageOptions | null }>({
    queryKey: ['big-deals-stages', taskId, mock, stagesUrl ?? ''],
    enabled,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      if (mock) return { steps: mockSteps(deal), change: mockChange(deal) };
      const r = await fetch(stagesUrl ?? `/api/big-deals-kanban/task/${taskId}/stages`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'Не удалось загрузить историю стадий');
      return j;
    },
  });
}

/** Лента смен стадии С ПОСТАНОВКИ ЗАДАЧИ, последняя сверху (Задачник, владелец 09.12: «показывал историю изменения»):
 *  стадия на момент постановки + все переходы после. Длинная — свёрнута до limit, «ещё N». Кто сменил — Битрикс в
 *  crm.stagehistory.list не отдаёт. Полная история с создания сделки — в поповере чипа стадии в шапке. */
export function StageTrail({ steps, since, limit = 4 }: { steps: BigStageStep[]; since: string; limit?: number }) {
  const [all, setAll] = useState(false);
  const t0 = Date.parse(since);
  const firstAfter = steps.findIndex(s => Date.parse(s.at) > t0);
  const from = firstAfter === -1 ? steps.length - 1 : Math.max(0, firstAfter - 1);
  const rows = steps.slice(Math.max(0, from)).map((s, i, a) => ({ s, before: Date.parse(s.at) <= t0, end: a[i + 1]?.at ?? null })).reverse();
  if (!rows.length) return <p className="text-[12.5px] text-[var(--color-text-muted)]">Битрикс не хранит историю этой сделки.</p>;
  const shown = all ? rows : rows.slice(0, limit);
  const now = Date.now();
  return (
    <div className="flex min-w-0 flex-col">
      <ol className="flex min-w-0 flex-col">
        {shown.map(({ s, before, end }, i) => (
          <li key={`${s.at}-${s.stageId}`} className="relative flex min-w-0 gap-2.5 pb-2.5 last:pb-0">
            {i < shown.length - 1 && <span className="absolute left-[5px] top-3 h-full w-px bg-[var(--color-border)]" aria-hidden />}
            <span className={`relative mt-1 h-[11px] w-[11px] shrink-0 rounded-full border-2 ${i === 0 ? 'border-[var(--color-accent)]' : 'border-transparent'}`}
              style={{ background: s.color ?? 'var(--color-text-muted)' }} aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className={`min-w-0 break-words text-[13px] ${i === 0 ? 'font-semibold' : ''} text-[var(--color-text)]`}>{s.name}</span>
              <span className="text-[11.5px] tabular-nums text-[var(--color-text-muted)]">
                {fmtDT(s.at)}
                {before ? ' · на момент постановки' : s.kind === 'funnel' ? ' · перенос в другую воронку' : ''}
                {' · '}{end ? span(Date.parse(end) - Date.parse(s.at)) : s.semantic ? 'итоговая стадия' : `сейчас, уже ${span(now - Date.parse(s.at))}`}
              </span>
            </div>
          </li>
        ))}
      </ol>
      {rows.length > limit && (
        <button type="button" onClick={() => setAll(v => !v)} className="mt-1 inline-flex min-h-11 items-center self-start text-[12.5px] text-[var(--color-accent)] hover:underline sm:min-h-8">
          {all ? 'Свернуть' : `Ещё ${rows.length - limit}`}
        </button>
      )}
    </div>
  );
}

export function StageBadge({ deal, taskId, mock = false, stagesUrl, onChanged }: { deal: BigDealInfo; taskId: number; mock?: boolean;
  /** Откуда брать историю (повторка — свой роут с проверкой доступа повторки); по умолчанию — роут больших. */ stagesUrl?: string;
  /** Окно больших: показать выбор новой стадии; вызывается с обновлённой карточкой после смены. */
  onChanged?: (card?: BigTaskCard) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const label = deal.stageName || (deal.closed === 'won' ? 'сделка выиграна' : deal.closed === 'lost' ? 'сделка проиграна' : '—');
  const since = deal.stageAt ?? null;
  const q = useStageSteps({ deal, taskId, mock, stagesUrl, enabled: false }); // грузим по открытию поповера
  const steps = q.data?.steps ?? [];
  const now = Date.now();
  const change = onChanged ? q.data?.change ?? null : null;

  const pick = async (stageId: string) => {
    if (busy) return;
    setBusy(stageId); setErr(null); setWarn(null);
    try {
      if (mock) { await new Promise(r => setTimeout(r, 400)); setWarn('Демо-режим: в Битрикс ничего не ушло'); return; }
      const r = await postBigAction({ type: 'deal_stage', taskId, stageId });
      if (r.warnings?.length) setWarn(r.warnings.join('; '));
      onChanged?.(r.card);
      void q.refetch();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  return (
    <Popover align="start" className="w-[340px] max-w-[calc(100vw-16px)] p-0"
      onOpenChange={o => { if (o && !q.data) void q.refetch(); }}
      trigger={
        <button type="button" title={onChanged ? 'Сменить стадию сделки и история стадий' : 'История стадий сделки'}
          className="inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded text-left">
          <span className={`inline-flex min-w-0 items-center gap-1 rounded px-2 py-0.5 text-[12.5px] font-semibold ${deal.stageColor ? '' : deal.closed === 'won' ? 'bg-[var(--color-positive)]/15 text-[var(--color-positive)]' : deal.closed === 'lost' ? 'bg-[var(--color-negative-soft)] text-[var(--color-negative)]' : 'bg-[var(--color-bg-hover)]'}`}
            style={deal.stageColor ? { background: deal.stageColor, color: onColor(deal.stageColor) } : undefined}>
            <span className="min-w-0 truncate">{label}</span><ChevronDown size={12} className="shrink-0 opacity-80" aria-hidden />
          </span>
          {since && (
            <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]" title={`В этой стадии с ${fmtDT(since)}`}>
              с {fmtDate(since)} · {span(now - Date.parse(since))}
            </span>
          )}
        </button>
      }>
      <div className="flex flex-col">
        <div className="border-b border-[var(--color-border)] px-3 py-2 text-[13px] font-semibold text-[var(--color-text)]">
          {change ? 'Стадия' : 'История стадий'} сделки № {deal.id}
        </div>
        {change && <StagePicker change={change} busy={busy} err={err} warn={warn} onPick={pick} />}
        {change && (
          <div className="border-b border-[var(--color-border)] px-3 pb-1 pt-2 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">История</div>
        )}
        {q.isFetching && !q.data && (
          <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-[var(--color-text-muted)]"><Loader2 size={14} className="animate-spin" /> Загружаю…</div>
        )}
        {q.isError && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-3 text-[13px] text-[var(--color-text-muted)]">
            {(q.error as Error).message}
            <button type="button" onClick={() => void q.refetch()} className="tap-target underline">Повторить</button>
          </div>
        )}
        {q.data && !steps.length && <div className="px-3 py-3 text-[13px] text-[var(--color-text-muted)]">Битрикс не хранит историю этой сделки.</div>}
        {steps.length > 0 && (
          <ol className="flex flex-col px-3 py-2">
            {steps.map((s, i) => {
              const next = steps[i + 1];
              const last = i === steps.length - 1;
              const dur = (next ? Date.parse(next.at) : now) - Date.parse(s.at);
              return (
                <li key={i} className="relative flex min-w-0 gap-2.5 pb-3 last:pb-1">
                  {/* Линия ленты и точка цветом стадии. */}
                  {!last && <span className="absolute left-[5px] top-3 h-full w-px bg-[var(--color-border)]" aria-hidden />}
                  <span className={`relative mt-1 h-[11px] w-[11px] shrink-0 rounded-full border-2 ${last ? 'border-[var(--color-accent)]' : 'border-transparent'}`}
                    style={{ background: s.color ?? 'var(--color-text-muted)' }} aria-hidden />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className={`min-w-0 break-words text-[13px] ${last ? 'font-semibold text-[var(--color-text)]' : 'text-[var(--color-text)]'}`}>{s.name}</span>
                      {s.kind === 'created' && <span className="text-[11px] text-[var(--color-text-muted)]">сделка создана</span>}
                      {s.kind === 'funnel' && <span className="text-[11px] text-[var(--color-text-muted)]">перенос в другую воронку</span>}
                    </div>
                    <div className="text-[11.5px] tabular-nums text-[var(--color-text-muted)]">
                      {fmtDT(s.at)} · {last ? (s.semantic ? 'итоговая стадия' : `сейчас, уже ${span(dur)}`) : span(dur)}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Popover>
  );
}

/** Список стадий воронки: текущая отмечена, финальные заблокированы с подсказкой. Кнопки ≥44px на таче. */
function StagePicker({ change, busy, err, warn, onPick }: {
  change: BigDealStageOptions; busy: string | null; err: string | null; warn: string | null; onPick: (id: string) => void;
}) {
  const finalHint = 'Закрыть сделку (выиграна / проиграна) можно только в Битриксе: там обязательные поля и причина отказа';
  return (
    <div className="flex flex-col border-b border-[var(--color-border)] px-2 py-2">
      <div className="px-1 pb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Сменить стадию</div>
      {!change.canChange && <div className="px-1 py-1 text-[12.5px] text-[var(--color-text-muted)]">{change.reason}</div>}
      {change.canChange && (
        <ul className="flex max-h-[45vh] flex-col overflow-y-auto">
          {change.stages.map(st => {
            const current = st.id === change.current;
            const locked = !!st.semantic;
            return (
              <li key={st.id}>
                <button type="button" disabled={current || locked || !!busy} onClick={() => onPick(st.id)}
                  title={locked ? finalHint : current ? 'Сделка сейчас в этой стадии' : `Перевести сделку в «${st.name}»`}
                  className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded px-2 text-left text-[13px] sm:min-h-9 ${current ? 'bg-[var(--color-accent-soft)] font-semibold text-[var(--color-text)]' : locked ? 'cursor-not-allowed text-[var(--color-text-muted)]' : 'text-[var(--color-text)] hover:bg-[var(--color-bg-hover)]'} disabled:cursor-default`}>
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: st.color ?? 'var(--color-text-muted)' }} aria-hidden />
                  <span className="min-w-0 flex-1 break-words">{st.name}</span>
                  {busy === st.id ? <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
                    : current ? <Check size={14} className="shrink-0 text-[var(--color-accent)]" aria-label="текущая" />
                    : locked ? <Lock size={12} className="shrink-0" aria-label="только в Битриксе" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {change.canChange && change.stages.some(s => s.semantic) && (
        <div className="px-1 pt-1 text-[11.5px] text-[var(--color-text-muted)]"><Lock size={10} className="mr-1 inline" aria-hidden />Выиграна / проиграна — только в Битриксе (обязательные поля, причина отказа).</div>
      )}
      {err && <div role="alert" className="px-1 pt-1 text-[12.5px] text-[var(--color-negative)]">{err}</div>}
      {warn && <div className="px-1 pt-1 text-[12.5px] text-[var(--color-warning)]">{warn}</div>}
    </div>
  );
}
