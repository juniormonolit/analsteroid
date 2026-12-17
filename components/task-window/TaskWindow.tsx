'use client';
// Общий каркас окна задачи — канбан больших чеков, канбан повторных и Задачник, чтобы окна не расходились (владелец
// 04.12: «функционал больших чеков в повторке», без копии; 08.12: «полное единообразие» — переехал из big-deals-kanban
// в components/task-window, ТЗ tz/2026-12-08_unify-kanbans.md). Здесь только раскладка и общие части; окно целиком —
// TaskWindowShell, данные и действия — у каждого канбана свои.
//  • TaskWindowBody — вкладки «Работа · Звонки и ИИ · Клиент»; «Работа»: слева информация и действия выбранной задачи,
//    справа вкладки задач над чатом на всю высоту; до 1024px — вкладки задач сверху + «Чат | Задача».
//  • TaskStrip — вкладки задач над чатом, как в браузере (владелец 25.11): эта задача и связанные по сделке.
//  • RelatedSide / RelatedChat — левая часть и чат связанной задачи (описание как в Битриксе, та же лента и ввод).
//  • CallsAndAi — «Звонки и ИИ»: подвкладки разговоры / ИИ-оценка / ИИ-анализ клиента (+ свои у канбана).
//  • LinksMenu — «Ссылки»: скопировать ссылку на окно, задача и сделка в Битриксе.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, ExternalLink, Link2 } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import { TabsRibbon } from '@/features/client-module/ui/CardHeader';
import { AiAnalysisTab, useAiAnalysisAccess } from '@/features/ai-analysis/ui/AiAnalysisTab';
import type { BigRelatedTask, BigTaskState } from '@/features/big-deals-kanban/engine/types';
import type { BigChatFile, BigChatMessage } from '@/features/big-deals-kanban/engine/taskDetails';
import { STATE_META, fmtDT } from '@/features/big-deals-kanban/ui/format';
import { BbText } from '@/features/big-deals-kanban/ui/BbText';
import { BxLink, Section } from './Section';
import { TaskChatPane } from './TaskChatPane';

export type TaskPane = 'work' | 'calls' | 'client';
export const shortPerson = (n: string) => { const [a, b] = n.split(' '); return b ? `${a} ${b[0]}.` : a; };
const linkBtn = 'inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)] sm:min-h-8';

/** Раскладка тела окна. Части «Работы» скрываются, а не размонтируются: черновики форм и чата не теряются. */
export function TaskWindowBody({ pane, onPane, seg, onSeg, strip, left, chat, calls, client }: {
  pane: TaskPane; onPane: (p: TaskPane) => void;
  seg: 'chat' | 'task'; onSeg: (s: 'chat' | 'task') => void;
  strip: ReactNode; left: ReactNode; chat: ReactNode;
  /** null/undefined — вкладки нет (Задачник: у практики/теории нет клиента и звонков, ТЗ 07.12 «единое окно»). */
  calls?: ReactNode; client?: ReactNode;
}) {
  const tabs: { key: TaskPane; label: string }[] = [
    { key: 'work', label: 'Работа' },
    ...(calls != null ? [{ key: 'calls' as const, label: 'Звонки и ИИ' }] : []),
    ...(client != null ? [{ key: 'client' as const, label: 'Клиент' }] : []),
  ];
  const segBtn = (on: boolean) => `min-h-10 flex-1 rounded-md text-[13px] font-medium ${on ? 'bg-[var(--color-bg-surface)] shadow-sm' : 'text-[var(--color-text-secondary)]'}`;
  return (
    <>
      {tabs.length > 1 && <div className="px-4"><TabsRibbon tabs={tabs} active={pane} onChange={onPane} /></div>}
      <div className={`min-h-0 flex-1 overflow-x-hidden px-4 py-3 ${pane === 'work' ? 'overflow-y-auto lg:overflow-hidden' : 'overflow-y-auto'}`}>
        <div className={pane === 'work' ? 'flex min-w-0 flex-col gap-3 lg:grid lg:h-full lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-4' : 'hidden'}>
          {strip && <div className="min-w-0 lg:hidden">{strip}</div>}
          <div className="flex rounded-lg bg-[var(--color-bg-hover)] p-1 lg:hidden" role="tablist" aria-label="Чат или задача">
            <button type="button" role="tab" aria-selected={seg === 'chat'} className={segBtn(seg === 'chat')} onClick={() => onSeg('chat')}>Чат</button>
            <button type="button" role="tab" aria-selected={seg === 'task'} className={segBtn(seg === 'task')} onClick={() => onSeg('task')}>Задача</button>
          </div>
          <div className={`${seg === 'task' ? 'flex' : 'hidden'} min-w-0 flex-col gap-3 lg:flex lg:min-h-0 lg:overflow-y-auto lg:pr-1`}>{left}</div>
          <div className={`${seg === 'chat' ? 'flex' : 'hidden'} min-w-0 flex-col gap-2 lg:flex lg:min-h-0`}>
            {strip && <div className="hidden min-w-0 lg:block">{strip}</div>}
            {chat}
          </div>
        </div>
        {pane === 'calls' && calls}
        {pane === 'client' && client}
      </div>
    </>
  );
}

export interface StripMain { label: string; person: string | null; url: string }

/** Вкладки задач над чатом. Лента по правилу 12 CLAUDE.md: min-w-0 у родителя, затухание у края, когда есть что
 *  листать, scrollbar-none, активная вкладка — в видимую область. Точка — новое с прошлого открытия, ↗ — в Битриксе. */
export function TaskStrip({ main, related, active, onPick, lastSeenAt, extra }: {
  main: StripMain; related: BigRelatedTask[]; active: number | 'main'; onPick: (k: number | 'main') => void;
  lastSeenAt: string | null; extra?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ l: false, r: false });
  const measure = () => { const el = box.current; if (!el) return; setFade({ l: el.scrollLeft > 2, r: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 }); };
  useEffect(() => { measure(); }, [related.length]);
  const first = useRef(true);
  useEffect(() => {
    const el = box.current?.querySelector(`[data-tab-key="${active}"]`) as HTMLElement | null;
    el?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: first.current ? 'auto' : 'smooth' });
    first.current = false;
  }, [active]);
  const tab = (on: boolean) => `group relative flex min-h-11 shrink-0 items-center gap-1.5 rounded-t-lg border border-b-0 px-3 text-[12.5px] sm:min-h-9 ${on ? 'border-[var(--color-border)] bg-[var(--color-bg-surface)] font-semibold text-[var(--color-text)]' : 'border-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`;
  return (
    <div className="relative min-w-0 border-b border-[var(--color-border)]">
      <div ref={box} onScroll={measure} className="scrollbar-none flex min-w-0 items-end gap-0.5 overflow-x-auto" role="tablist" aria-label="Задачи по сделке">
        <div className={tab(active === 'main')} data-tab-key="main">
          <button type="button" role="tab" aria-selected={active === 'main'} onClick={() => onPick('main')} className="flex items-center gap-1.5">
            {main.label}{main.person && <span className="font-normal text-[var(--color-text-muted)]">· {shortPerson(main.person)}</span>}
          </button>
          <a href={main.url} target="_blank" rel="noreferrer" title="Эта задача в Битриксе" className="tap-target text-[var(--color-text-muted)] hover:text-[var(--color-accent)]">↗</a>
        </div>
        {related.map(r => {
          const isNew = !!lastSeenAt && !!r.changedAt && r.changedAt > lastSeenAt;
          return (
            <div key={r.id} className={tab(active === r.id)} data-tab-key={r.id}>
              <button type="button" role="tab" aria-selected={active === r.id} onClick={() => onPick(r.id)} className="flex items-center gap-1.5" title={r.title}>
                {isNew && <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-accent)]" title="Новое с прошлого раза" />}
                <StateDot state={r.state} />
                {r.groupName ?? 'Связанная'} <span className="font-normal text-[var(--color-text-muted)]">· {r.responsible ? shortPerson(r.responsible.name) : '—'}{r.scope ? ` · ${r.scope}` : ''}</span>
              </button>
              <a href={r.url} target="_blank" rel="noreferrer" title="Задача в Битриксе" className="tap-target text-[var(--color-text-muted)] hover:text-[var(--color-accent)]">↗</a>
            </div>
          );
        })}
        {extra}
      </div>
      {fade.l && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-[var(--color-bg)] to-transparent" />}
      {fade.r && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--color-bg)] to-transparent" />}
    </div>
  );
}

export function StateDot({ state }: { state: BigTaskState }) {
  return <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${state === 'done' ? 'bg-[var(--color-positive)]' : state === 'control' ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-warning)]'}`} title={STATE_META[state].label} />;
}

export type RelData = { chat: BigChatMessage[] | null; description: string; descriptionBb?: string };

/** Данные связанной задачи (переписка + описание) — общие для левой части и чата: один запрос на вкладку. */
export function useRelated(url: string, mockData?: RelData) {
  return useQuery<RelData>({
    queryKey: ['task-window-related', url, !!mockData],
    queryFn: async () => {
      if (mockData) return mockData;
      const r = await fetch(url);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j;
    },
    staleTime: 60_000,
  });
}

/** Левая часть, когда открыта связанная задача: свои кнопки (владелец 25.11: «кнопки — от того, какая задача открыта»)
 *  и её информация — описание как в Битриксе (таблица товаров, цена конкурента, комментарий). */
export function RelatedSide({ rel, dataUrl, mockData, onMention, buttons }: {
  rel: BigRelatedTask; dataUrl: string; mockData?: RelData;
  /** Нет — окно только читает задачу (Задачник, 17.12): кнопки упоминания нет. */
  onMention?: () => void; buttons?: ReactNode;
}) {
  const q = useRelated(dataUrl, mockData);
  const bb = q.data?.descriptionBb || q.data?.description || '';
  const btn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-[var(--color-border)] px-3 text-[13px] hover:bg-[var(--color-bg-hover)]';
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {rel.responsible && onMention && <button type="button" className={btn} onClick={onMention} title="Вставить упоминание исполнителя в сообщение — Битрикс пришлёт ему уведомление">@ {shortPerson(rel.responsible.name)}</button>}
        {buttons}
        <a href={rel.url} target="_blank" rel="noreferrer" className={btn}><ExternalLink size={13} /> Открыть в Битриксе</a>
      </div>
      <Section title={rel.scope ? `${rel.groupName ?? 'Связанная задача'} · ${rel.scope}` : rel.groupName ?? 'Связанная задача'} extra={<BxLink href={rel.url}>Задача № {rel.id}</BxLink>}>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="min-w-0 break-words font-medium">{rel.title}</p>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">
            <span className={`rounded px-1.5 py-0.5 text-[11.5px] ${STATE_META[rel.state].cls}`}>{STATE_META[rel.state].label}</span>
            {rel.responsible && <span>Исполнитель: <b className="font-medium text-[var(--color-text)]">{rel.responsible.name}</b></span>}
            {rel.changedAt && <span>изм. {fmtDT(rel.changedAt)}</span>}
          </div>
          {q.isLoading && <p className="text-[var(--color-text-muted)]">Загружаю описание…</p>}
          {q.error && <p className="text-[var(--color-negative)]">{(q.error as Error).message}</p>}
          {bb ? <div className="rounded-md bg-[var(--color-bg-hover)] px-3 py-2"><BbText text={bb} /></div> : q.data && <p className="text-[var(--color-text-muted)]">Описания нет.</p>}
        </div>
      </Section>
    </>
  );
}

/** Чат связанной задачи — та же лента и тот же ввод, что у основной задачи; отправка и правка — у канбана. */
export function RelatedChat({ rel, dataUrl, mockData, me, lastSeenAt, inject, fileHref, onSend, onEdit, className = '' }: {
  rel: BigRelatedTask; dataUrl: string; mockData?: RelData; me: string | null; lastSeenAt: string | null;
  inject: { text: string; key: number } | null;
  fileHref?: (f: BigChatFile) => string | null;
  /** Отправка; mock — вернуть 'mock', сообщение добавится локально. Нет — только чтение (Задачник, 17.12):
   *  вместо ввода — подсказка «написать — в Битриксе». */
  onSend?: (text: string, attachments: string[]) => Promise<string[] | void | 'mock'>;
  onEdit?: (messageId: number, text: string) => Promise<void>;
  className?: string;
}) {
  const [mockSent, setMockSent] = useState<BigChatMessage[]>([]);
  const q = useRelated(dataUrl, mockData);
  const chat = q.data?.chat ? [...q.data.chat, ...mockSent] : null;
  return (
    <TaskChatPane messages={chat} me={me} roles={rel.responsible ? { [rel.responsible.id]: 'исполнитель' } : {}} lastSeenAt={lastSeenAt}
      fileHref={fileHref} loading={q.isLoading} error={q.error ? (q.error as Error).message : null} className={className}
      onEdit={onEdit ? async (messageId, text) => { await onEdit(messageId, text); await q.refetch(); } : undefined}
      footer={onSend ? undefined : (
        <p className="border-t border-[var(--color-border)] px-3 py-2 text-[12px] text-[var(--color-text-muted)]">
          Здесь переписка только для чтения — написать в эту задачу: <a href={rel.url} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] underline">в Битриксе ↗</a>
        </p>
      )}
      composer={!onSend ? null : {
        compact: true, mock: !!mockData, inject,
        placeholder: `Сообщение в задачу${rel.responsible ? ` (${rel.responsible.name})` : ''} — от вашего имени`,
        mentions: rel.responsible ? [{ id: rel.responsible.id, name: rel.responsible.name, role: 'исполнитель' }] : [],
        onSend: async (text, attachments) => {
          const r = await onSend(text, attachments);
          if (r === 'mock') { setMockSent(m => [...m, { id: Date.now(), authorId: me ?? 'me', author: 'Вы', at: new Date().toISOString(), text, system: false }]); return; }
          await q.refetch();
          return r;
        },
      }} />
  );
}

export interface ExtraSub { key: string; label: string; node: ReactNode }

/** «Звонки и ИИ» (владелец 25.11: «ИИ-оценку сделки и ИИ-анализ свести вместе, можно на вкладке Звонки»). */
export function CallsAndAi({ hasClient, contactId, companyId, mock, calls, aiCheck, extra = [], aiCheckLabel = 'ИИ-оценка сделки' }: {
  hasClient: boolean; contactId: number | null; companyId: number | null; mock: boolean;
  calls: ReactNode; aiCheck: ReactNode; extra?: ExtraSub[]; aiCheckLabel?: string;
}) {
  const params: Record<string, string> = companyId ? { companyId: String(companyId) } : contactId ? { contactId: String(contactId) } : {};
  const qs = new URLSearchParams(params).toString();
  const ai = useAiAnalysisAccess(qs, hasClient && !mock);
  const [sub, setSub] = useState<string>('calls');
  const subs: { k: string; l: string }[] = [
    { k: 'calls', l: 'Разговоры' },
    ...extra.map(x => ({ k: x.key, l: x.label })),
    ...(aiCheck ? [{ k: 'check', l: aiCheckLabel }] : []),
    ...(ai.allowed ? [{ k: 'ai', l: 'ИИ-анализ клиента' }] : []),
  ];
  if (!hasClient && !extra.length) return <p className="text-[var(--color-text-muted)]">У задачи нет сделки с клиентом — звонков не найти.</p>;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {subs.length > 1 && (
        <div role="tablist" aria-label="Звонки и ИИ" className="flex min-w-0 flex-wrap gap-1.5">
          {subs.map(x => (
            <button key={x.k} type="button" role="tab" aria-selected={sub === x.k} onClick={() => setSub(x.k)}
              className={`min-h-11 rounded-full border px-3.5 text-[12.5px] sm:min-h-9 ${sub === x.k ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>{x.l}</button>
          ))}
        </div>
      )}
      {sub === 'calls' && (hasClient ? calls : <p className="text-[var(--color-text-muted)]">У задачи нет сделки с клиентом — звонков не найти.</p>)}
      {extra.map(x => sub === x.key && <div key={x.key} className="min-w-0">{x.node}</div>)}
      {sub === 'check' && aiCheck}
      {sub === 'ai' && ai.allowed && <AiAnalysisTab qs={qs} params={params} cardClientType={null} />}
    </div>
  );
}

/** Список задач по сделке (подвкладка «Задачи по сделке»): клик — открыть её чат в «Работе». */
export function RelatedList({ main, related, onPick }: { main: StripMain & { state: BigTaskState }; related: BigRelatedTask[]; onPick: (k: number | 'main') => void }) {
  const row = 'flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border border-[var(--color-border)] px-3 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-hover)]';
  return (
    <div className="flex min-w-0 max-w-[800px] flex-col gap-1.5">
      <button type="button" className={row} onClick={() => onPick('main')}>
        <StateDot state={main.state} /><span className="min-w-0 flex-1 truncate font-medium">{main.label}</span>
        <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">{main.person ? shortPerson(main.person) : ''}</span>
      </button>
      {related.map(r => (
        <button key={r.id} type="button" className={row} onClick={() => onPick(r.id)} title={r.title}>
          <StateDot state={r.state} />
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span>
            <span className="block truncate text-[11.5px] text-[var(--color-text-muted)]">{r.groupName ?? 'Задача'}{r.scope ? ` · ${r.scope}` : ''} · {STATE_META[r.state].label}{r.changedAt ? ` · изм. ${fmtDT(r.changedAt)}` : ''}</span></span>
          <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">{r.responsible ? shortPerson(r.responsible.name) : '—'}</span>
        </button>
      ))}
      {!related.length && <p className="text-[12.5px] text-[var(--color-text-muted)]">Других задач по сделке за 60 дней нет.</p>}
    </div>
  );
}

/** «Ссылки» (Fable 25.11): ссылка на окно, задача и сделка в Битриксе.
 *  17.12 (владелец: «хотелось бы копировать, а не переходить… чтобы везде было „Скопировать“»): у каждой ссылки на
 *  Битрикс справа — кнопка «Скопировать»; клик по самой строке по-прежнему открывает Битрикс. */
export function LinksMenu({ copyUrl, links }: { copyUrl: string; links: { href: string; label: string }[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, url: string, what: string) => {
    try { await navigator.clipboard.writeText(url); } catch { window.prompt(`Скопируйте ссылку: ${what}`, url); return; }
    setCopied(key); setTimeout(() => setCopied(c => (c === key ? null : c)), 1500);
  };
  const item = 'flex min-h-11 w-full items-center gap-2 rounded px-2.5 text-left text-[13px] hover:bg-[var(--color-bg-hover)] sm:min-h-9';
  const copyBtn = 'tap-target flex min-h-11 shrink-0 items-center gap-1 rounded px-2 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text)] sm:min-h-9';
  return (
    <Popover align="end" className="w-[23rem] max-w-[calc(100vw-16px)] p-1"
      trigger={<button type="button" className={`${linkBtn} gap-1`} title="Ссылки"><Link2 size={13} /> Ссылки <ChevronDown size={12} /></button>}>
      <div className="flex flex-col">
        <button type="button" onClick={() => copy('card', `${window.location.origin}${copyUrl}`, 'карточка')} className={item}>
          {copied === 'card' ? <Check size={14} className="text-[var(--color-positive)]" /> : <Link2 size={14} />} {copied === 'card' ? 'Скопировано' : 'Скопировать ссылку на карточку'}
        </button>
        {links.map(l => (
          <div key={l.href} className="flex items-center gap-1">
            <a href={l.href} target="_blank" rel="noreferrer" className={`${item} min-w-0 flex-1`} title="Открыть в Битриксе">
              <ExternalLink size={14} className="shrink-0" /> <span className="truncate">{l.label}</span>
            </a>
            <button type="button" className={copyBtn} title={`Скопировать ссылку: ${l.label}`} aria-label={`Скопировать ссылку: ${l.label}`}
              onClick={() => copy(l.href, l.href, l.label)}>
              {copied === l.href ? <><Check size={14} className="text-[var(--color-positive)]" /> Скопировано</> : <><Copy size={14} /> Скопировать</>}
            </button>
          </div>
        ))}
      </div>
    </Popover>
  );
}
