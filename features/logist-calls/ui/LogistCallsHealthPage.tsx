'use client';
// «Звонки логистов → кого чинить» (владелец 21.12): по каждому действующему логисту — есть ли звонки, записи и
// расшифровки в двух источниках, итоговая метка. Обновляется раз в минуту. Телефон — карточки, планшет+ — таблица.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/client/apiFetch';
import type { HealthStatus, LogistCallsHealth, LogistHealthRow, SourceAgg, SourceInfo } from '../engine/model';
import { STATUS_ORDER, WINDOW, WINDOW_SHORT } from '../engine/model';

const STATUS_TONE: Record<HealthStatus, string> = {
  never: 'text-[var(--color-negative)]',
  no_calls: 'text-[var(--color-negative)]',
  no_talk: 'text-[var(--color-negative)]',
  no_records: 'text-[var(--color-negative)]',
  no_transcripts: 'text-[var(--color-warning,#b7791f)]',
  partial: 'text-[var(--color-warning,#b7791f)]',
  ok: 'text-[var(--color-positive)]',
};
const STATUS_SHORT: Record<HealthStatus, string> = {
  never: 'Звонков нет вообще', no_calls: `Нет звонков ${WINDOW} дн.`, no_talk: 'Только недозвоны', no_records: 'Без записей',
  no_transcripts: 'Без расшифровок', partial: 'Расшифрована часть', ok: 'Ок',
};

const fmtDT = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) : '—');
const fmtD = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Europe/Moscow' });

/** staleText — своя подпись «стоит»: у va.calls_logist источник жив на Roan, просто к нам не переносится. */
function SourceBanner({ title, hint, s, staleText }: { title: string; hint: string; s: SourceInfo; staleText?: (since: string) => string }) {
  const stale = !s.lastAt || !!s.staleSince;
  const tone = staleText ? 'var(--color-warning,#b7791f)' : 'var(--color-negative)';
  return (
    <div className="min-w-0 flex-1 rounded-xl border p-3 text-[13px]" style={{ borderColor: stale ? tone : 'var(--color-border)' }}>
      <div className="font-semibold">{title}</div>
      <div className="text-[12px] text-[var(--color-text-muted)]">{hint}</div>
      <div className={`mt-1 ${stale ? 'font-semibold' : 'text-[var(--color-positive)]'}`} style={stale ? { color: tone } : undefined}>
        {!s.lastAt ? 'Источник пуст'
          : stale ? (staleText ? staleText(fmtDT(s.staleSince)) : `Стоит с ${fmtDT(s.staleSince)} — новых звонков нет`)
          : `Живой: последний звонок ${fmtDT(s.lastAt)}`}
      </div>
    </div>
  );
}

/** «последний · 7д/14д · разговоров · с записью · расшифровано» одной строкой (карточка телефона). */
function aggLine(a: SourceAgg) {
  return `последний ${fmtDT(a.lastAt)} · ${a.n7}/${a.n14} · разговоров ${a.talk14} · записей ${a.rec14} · расшифр. ${a.tr14}`;
}

function AggCells({ a, dim }: { a: SourceAgg; dim?: boolean }) {
  const cls = `px-2 py-2 tabular-nums ${dim ? 'text-[var(--color-text-muted)]' : ''}`;
  return (
    <>
      <td className={`${cls} whitespace-nowrap border-l border-[var(--color-border)]`}>{fmtDT(a.lastAt)}</td>
      <td className={cls}>{a.n7}</td>
      <td className={cls}>{a.n14}</td>
      <td className={cls}>{a.talk14}</td>
      <td className={`${cls} ${!dim && a.talk14 > 0 && a.rec14 === 0 ? 'font-semibold text-[var(--color-negative)]' : ''}`}>{a.rec14}</td>
      <td className={`${cls} ${!dim && a.rec14 > 0 && a.tr14 === 0 ? 'font-semibold text-[var(--color-negative)]' : ''}`}>{a.tr14}</td>
    </>
  );
}

export function LogistCallsHealthPage() {
  const [onlyBad, setOnlyBad] = useState(false);
  const q = useQuery<LogistCallsHealth>({
    queryKey: ['logist-calls-health'],
    queryFn: async () => {
      const r = await apiFetch('/api/logist-calls/health');
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? 'Ошибка загрузки');
      return j;
    },
    refetchInterval: 60_000,
  });

  const counts = useMemo(() => {
    const m = new Map<HealthStatus, number>();
    for (const r of q.data?.rows ?? []) m.set(r.status, (m.get(r.status) ?? 0) + 1);
    return m;
  }, [q.data]);
  const rows: LogistHealthRow[] = (q.data?.rows ?? []).filter(r => !onlyBad || r.status !== 'ok');
  const allDead = !!q.data && (!q.data.sources.all.lastAt || !!q.data.sources.all.staleSince);

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="mx-auto flex max-w-6xl min-w-0 flex-col gap-3 p-4">
        <div>
          <h1 className="text-[20px] font-bold">Звонки логистов: кого чинить</h1>
          <p className="text-[13px] text-[var(--color-text-muted)]">
            Каждый действующий логист (учётка Битрикса за ним сейчас): есть ли звонки, записи и расшифровки за {WINDOW_SHORT} и {WINDOW} дней.
            Считаются звонки с даты, когда учётка закреплена за логистом. Обновляется раз в минуту
            {q.data ? `, сейчас — ${fmtDT(q.data.generatedAt)}` : ''}.
          </p>
        </div>

        {q.isLoading && <div className="text-sm text-[var(--color-text-muted)]">Собираем состояние…</div>}
        {q.error && <div className="text-sm text-[var(--color-negative)]">{q.error instanceof Error ? q.error.message : 'Ошибка'}</div>}

        {q.data && (
          <>
            <div className="flex flex-col gap-2 sm:flex-row">
              {/* 21.12 (Маркус, Roan): n8n пишет va.calls_logist на Roan без дыр, в Монолитику перенос не сделан —
                  «стоит» здесь значит «к нам не переносится», а не «логисты не звонят». Снять подпись после переноса. */}
              <SourceBanner title="Все звонки логиста" hint="va.calls_logist — поставщикам, менеджерам, клиентам" s={q.data.sources.all}
                staleText={since => `У нас последние данные ${since}: звонки пишутся в базу Roan, в Монолитику пока не переносятся`} />
              <SourceBanner title="Звонки по сделкам" hint="va.calls — звонки, привязанные к сделке" s={q.data.sources.deals} />
            </div>
            {allDead && (
              <div className="text-[12.5px] text-[var(--color-text-muted)]">
                Пока «Все звонки» к нам не переносятся, метка строится только по звонкам по сделкам: звонки поставщикам туда
                не попадают, поэтому «нет звонков» у логиста — это «нет звонков по сделкам», а не тишина.
                Запись и расшифровка есть примерно у 20% звонков логистов — у привязанных к делу в CRM; остальные без записи.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              {STATUS_ORDER.filter(s => counts.get(s)).map(s => (
                <span key={s} className={`rounded-lg border border-[var(--color-border)] px-2 py-1 ${STATUS_TONE[s]}`}>
                  {STATUS_SHORT[s]} · {counts.get(s)}
                </span>
              ))}
              <button type="button" aria-pressed={onlyBad} onClick={() => setOnlyBad(v => !v)}
                className={`min-h-11 rounded-lg border px-3 ${onlyBad ? 'border-[var(--color-accent)] font-semibold text-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
                Только проблемные
              </button>
            </div>

            {rows.length === 0 && <div className="text-sm text-[var(--color-text-muted)]">{onlyBad ? 'Проблем нет.' : 'Нет действующих логистов в карте учёток.'}</div>}

            {/* Телефон: карточки */}
            <div className="flex flex-col gap-2 md:hidden">
              {rows.map(r => (
                <div key={r.logistId} className="rounded-xl border border-[var(--color-border)] p-3 text-[13px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <b className="min-w-0 break-words text-[14px]">{r.name}</b>
                    <span className="shrink-0 text-[11.5px] text-[var(--color-text-muted)]">{r.code ?? ''} · Б{r.bitrixId}</span>
                  </div>
                  <div className={`font-semibold ${STATUS_TONE[r.status]}`}>{r.label}</div>
                  <div className="mt-1 break-words"><span className="text-[var(--color-text-muted)]">По сделкам: </span>{aggLine(r.deals)}
                    {r.deals.notOwner14 ? <span className="text-[var(--color-text-muted)]"> · по чужим сделкам {r.deals.notOwner14}</span> : null}</div>
                  <div className={`break-words ${allDead ? 'text-[var(--color-text-muted)]' : ''}`}><span className="text-[var(--color-text-muted)]">Все звонки: </span>{aggLine(r.all)}</div>
                  <div className="text-[11.5px] text-[var(--color-text-muted)]">Учётка за ним с {fmtD(r.since)}</div>
                </div>
              ))}
            </div>

            {/* Планшет и шире: таблица */}
            {rows.length > 0 && (
              <div className="scroll-x hidden rounded-xl border border-[var(--color-border)] md:block">
                <table className="w-full min-w-[1100px] text-[12.5px]">
                  <thead className="text-left text-[var(--color-text-muted)]">
                    <tr className="border-b border-[var(--color-border)]">
                      <th className="min-w-[170px] px-2 py-1" rowSpan={2}>Логист</th>
                      <th className="min-w-[160px] px-2 py-1" rowSpan={2}>Состояние</th>
                      <th className="border-l border-[var(--color-border)] px-2 py-1 text-center" colSpan={6}>По сделкам (va.calls)</th>
                      <th className={`border-l border-[var(--color-border)] px-2 py-1 text-center ${allDead ? 'text-[var(--color-warning,#b7791f)]' : ''}`} colSpan={6}>
                        Все звонки (va.calls_logist){allDead ? ' — к нам не переносятся' : ''}
                      </th>
                    </tr>
                    <tr className="border-b border-[var(--color-border)]">
                      {[0, 1].map(i => (
                        <SubHead key={i} />
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => (
                      <tr key={r.logistId} className="border-b border-[var(--color-border)] align-top">
                        <td className="px-2 py-2">
                          <div className="font-semibold">{r.name}</div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">{r.code ?? ''} · Битрикс {r.bitrixId} · с {fmtD(r.since)}</div>
                        </td>
                        <td className={`px-2 py-2 font-semibold ${STATUS_TONE[r.status]}`}>
                          {r.label}
                          {r.deals.notOwner14 ? <div className="text-[11px] font-normal text-[var(--color-text-muted)]">по чужим сделкам: {r.deals.notOwner14}</div> : null}
                        </td>
                        <AggCells a={r.deals} />
                        <AggCells a={r.all} dim={allDead} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
              Колонки: последний звонок; звонков за {WINDOW_SHORT} / {WINDOW} дней; из звонков за {WINDOW} дней — состоявшихся разговоров,
              с записью, с расшифровкой. «По сделкам» включает звонки по чужим сделкам (логист там не ответственный) и звонки,
              запись которых n8n не сохранил. Номера и тексты разговоров здесь не показываются.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function SubHead() {
  return (
    <>
      <th className="whitespace-nowrap border-l border-[var(--color-border)] px-2 py-1 font-normal">Последний</th>
      <th className="px-2 py-1 font-normal">{WINDOW_SHORT} дн.</th>
      <th className="px-2 py-1 font-normal">{WINDOW} дн.</th>
      <th className="px-2 py-1 font-normal">Разговоров</th>
      <th className="px-2 py-1 font-normal">С записью</th>
      <th className="px-2 py-1 font-normal">Расшифр.</th>
    </>
  );
}
