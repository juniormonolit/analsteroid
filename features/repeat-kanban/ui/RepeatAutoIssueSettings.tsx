'use client';
// «Автопостановка» в настройках канбана повторных (ТЗ 07.12, п. 10): по отделам (РОП) — держать у каждого
// менеджера не меньше N активных задач повторки, не больше M новых в день. Движок — engine/autoIssue.ts,
// хранение — repeat_kanban_settings.auto_issue (миграция 321). Только админам (как вся панель настроек).
// Вкладка панели RepeatKanbanSettings: <RepeatAutoIssueTab settings templates rops />.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Save, Trash2 } from 'lucide-react';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { KanbanSettings, MessageTemplate } from '../engine/settings';
import { AUTO_DAILY_DEFAULT, AUTO_MIN_DEFAULT, AUTO_TODAY_DEFAULT, type AutoIssueBy, type AutoIssueDept } from '../engine/autoIssueRule';

export interface RopOption { id: string; name: string; managers: number }

const QK = ['repeat-kanban-settings'] as const;
const fieldCls = 'w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base text-[var(--color-text)] sm:text-sm';
const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm transition-colors disabled:opacity-50';
const BTN_PRIMARY = `${BTN} border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)] hover:opacity-90`;

const BY_OPTIONS: { by: AutoIssueBy; label: string; hint: string }[] = [
  { by: 'today', label: 'Дел на сегодня', hint: 'Открытые сделки менеджера, где ближайшее дело — на сегодня или просрочено. Задачи, перенесённые на другой день, место не занимают. Очередь РОПа этого отдела выдаётся по тому же правилу.' },
  { by: 'tasks', label: 'Активных задач', hint: 'Все открытые задачи повторки, вместе с перенесёнными на будущее.' },
];

interface Row { ropId: string; enabled: boolean; by: AutoIssueBy; minTasks: string; minToday: string; dailyLimit: string; templateId: string }
const toRow = (d: AutoIssueDept): Row => ({ ropId: d.ropId, enabled: d.enabled, by: d.by, minTasks: String(d.minTasks), minToday: String(d.minToday), dailyLimit: String(d.dailyLimit), templateId: d.templateId ? String(d.templateId) : '' });
const key = (rows: Row[]) => JSON.stringify(rows);

export function RepeatAutoIssueTab({ settings, templates, rops }: { settings: KanbanSettings; templates: MessageTemplate[]; rops: RopOption[] }) {
  const qc = useQueryClient();
  const initial = (settings.autoIssue ?? []).map(toRow);
  const [rows, setRows] = useState<Row[]>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = key(rows) !== key(initial);
  const ropName = (id: string) => rops.find(r => r.id === id)?.name ?? `РОП ${id}`;
  const free = rops.filter(r => !rows.some(x => x.ropId === r.id));
  const tplOptions = templates.map(t => ({ value: String(t.id), label: t.name }));

  const patch = (i: number, p: Partial<Row>) => { setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...p } : r))); setMsg(null); };

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const autoIssue = rows.map(r => ({ ropId: r.ropId, enabled: r.enabled, by: r.by, minTasks: Number(r.minTasks), minToday: Number(r.minToday), dailyLimit: Number(r.dailyLimit), templateId: r.templateId ? Number(r.templateId) : null }));
      const res = await fetch('/api/repeat-kanban/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: { autoIssue } }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((j as { error?: string }).error || `Ошибка ${res.status}`);
      qc.setQueryData(QK, j);
      setRows(((j as { settings: KanbanSettings }).settings.autoIssue ?? []).map(toRow));
      setMsg({ ok: true, text: 'Сохранено' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Не удалось сохранить' });
    } finally { setBusy(false); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <p className="text-xs text-[var(--color-text-muted)]">
        Если у менеджера отдела мало работы, а очередь РОПа пуста, система сама ставит задачу
        по самому перспективному заказчику его пула (тот же порядок, что у очереди: окно, потенциал, тип заказчика).
        Постановщик — РОП отдела, в описании пометка «Автопостановка». Срок — сегодня, 19:00. По будням с 9 до 18 МСК, одна задача за проход.
      </p>
      {rows.length === 0 && <p className="text-[var(--color-text-muted)]">Ни одному отделу не включена.</p>}
      {rows.map((r, i) => (
        <div key={r.ropId} className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-border)] p-3">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={r.enabled} onChange={e => patch(i, { enabled: e.target.checked })} className="h-4 w-4 shrink-0" />
              <span className="truncate font-medium">Отдел: {ropName(r.ropId)}</span>
            </label>
            <button type="button" aria-label="Убрать отдел" onClick={() => { setRows(rs => rs.filter((_, j) => j !== i)); setMsg(null); }}
              className="tap-target shrink-0 rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-negative)]">
              <Trash2 size={14} />
            </button>
          </div>
          <div className="flex flex-col gap-1">
            <span>Ставить, когда у менеджера мало</span>
            <div role="radiogroup" aria-label="Чем мерить занятость" className="flex min-w-0 flex-wrap gap-1.5">
              {BY_OPTIONS.map(o => (
                <button key={o.by} type="button" role="radio" aria-checked={r.by === o.by} onClick={() => patch(i, { by: o.by })}
                  className={`${BTN} ${r.by === o.by ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
                  {o.label}
                </button>
              ))}
            </div>
            <span className="text-xs text-[var(--color-text-muted)]">{BY_OPTIONS.find(o => o.by === r.by)!.hint}</span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span>{r.by === 'today' ? 'Меньше стольких сделок с делами' : 'Минимум активных задач'}</span>
              <input type="number" inputMode="numeric" min={1} max={50} step={1} value={r.by === 'today' ? r.minToday : r.minTasks}
                onChange={e => patch(i, r.by === 'today' ? { minToday: e.target.value } : { minTasks: e.target.value })} className={fieldCls} />
            </label>
            <label className="flex flex-col gap-1">
              <span>Не больше новых в день</span>
              <input type="number" inputMode="numeric" min={1} max={50} step={1} value={r.dailyLimit} onChange={e => patch(i, { dailyLimit: e.target.value })} className={fieldCls} />
            </label>
          </div>
          <div className="flex flex-col gap-1">
            <span>Шаблон описания</span>
            <SearchSelect options={tplOptions} value={r.templateId} onChange={v => patch(i, { templateId: v })} allLabel="По умолчанию: частным и юрлицам — свой" className="w-full" ariaLabel="Шаблон описания" />
            <span className="text-xs text-[var(--color-text-muted)]">Выбранный здесь шаблон уйдёт всем заказчикам отдела. Шаблон для юрлиц отмечается во вкладке шаблонов.</span>
          </div>
          <span className="text-xs text-[var(--color-text-muted)]">Лимит в день общий с очередью РОПа.</span>
        </div>
      ))}
      {free.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="inline-flex items-center gap-1"><Plus size={14} /> Добавить отдел</span>
          <SearchSelect options={free.map(r => ({ value: r.id, label: r.name, hint: `менеджеров: ${r.managers}` }))} value=""
            placeholder="Выберите РОПа…" className="w-full" ariaLabel="Добавить отдел"
            onChange={v => { if (v) { setRows(rs => [...rs, { ropId: v, enabled: true, by: 'today', minTasks: String(AUTO_MIN_DEFAULT), minToday: String(AUTO_TODAY_DEFAULT), dailyLimit: String(AUTO_DAILY_DEFAULT), templateId: '' }]); setMsg(null); } }} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} disabled={busy || !dirty} className={BTN_PRIMARY}>
          <Save size={16} /> {busy ? 'Сохраняю…' : 'Сохранить'}
        </button>
        {msg && <span className={msg.ok ? 'text-[var(--color-positive)]' : 'text-[var(--color-negative)]'}>{msg.text}</span>}
      </div>
    </div>
  );
}
