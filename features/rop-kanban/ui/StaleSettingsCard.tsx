'use client';
// Карточка настроек рассылки «Висяков» (bot_channels.rop_cycles): вкл/выкл, предпросмотр/боевой. Только супер-админ.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Seg } from '@/features/reports/ui/FiltersMenu';

interface SettingsDto { installed: boolean; enabled: boolean; mode: 'preview' | 'live'; recipients: string[]; previewTo: string; names: Record<string, string> }

export function SettingsCard() {
  const qc = useQueryClient();
  const [confirmLive, setConfirmLive] = useState(false);
  const { data } = useQuery<SettingsDto>({
    queryKey: ['rop-kanban-stale-settings'],
    queryFn: async () => { const r = await fetch('/api/rop-kanban/stale/settings'); if (!r.ok) throw new Error(String(r.status)); return r.json(); },
  });
  const save = useMutation({
    mutationFn: async (patch: Partial<Pick<SettingsDto, 'enabled' | 'mode'>>) => {
      const r = await fetch('/api/rop-kanban/stale/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
      return j;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rop-kanban-stale-settings'] }),
  });
  if (!data) return null;
  if (!data.installed) return <div className="rounded-lg bg-[var(--color-bg-surface)] p-3 text-sm text-[var(--color-text-muted)]">Рассылка не установлена: нужна миграция 310.</div>;
  const nm = (id: string) => data.names[id] ?? `#${id}`;
  return (
    <section className="rounded-xl bg-[var(--color-bg-surface)] p-3 text-sm" aria-label="Рассылка директору">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="font-medium text-[var(--color-text)]">Рассылка ботом:</span>
        <Seg tall disabled={save.isPending} options={['off', 'on'] as ('off' | 'on')[]} labels={{ off: 'Выключена', on: 'Включена' }}
          value={data.enabled ? 'on' : 'off'} onChange={v => save.mutate({ enabled: v === 'on' })} />
        <Seg tall disabled={save.isPending} options={['preview', 'live'] as ('preview' | 'live')[]} labels={{ preview: 'Предпросмотр', live: 'Боевой' }}
          value={data.mode} onChange={v => (v === 'live' ? data.mode !== 'live' && setConfirmLive(true) : save.mutate({ mode: 'preview' }))} />
      </div>
      <p className="mt-2 text-xs text-[var(--color-text-muted)]">
        {data.mode === 'preview'
          ? `Предпросмотр: отчёт уходит только одному получателю — ${nm(data.previewTo)}.`
          : `Боевой: отчёт уходит ${data.recipients.map(nm).join(', ') || 'никому (получатели не заданы)'}.`}
        {' '}Получатели — «Настройки → Боты → Аналитик», функция «Висяки по РОПам». Сейчас: {data.recipients.map(nm).join(', ') || '—'}.
      </p>
      {save.error && <p className="mt-1 text-xs text-[var(--color-negative)]">{(save.error as Error).message}</p>}
      <ConfirmDialog open={confirmLive} title="Включить боевую рассылку?"
        description={`Отчёт по РОПам будет уходить ${data.recipients.map(nm).join(', ') || 'никому'} в 12:15, 16:15 и 17:45 рабочих дней.`}
        confirmLabel="Включить" pending={save.isPending}
        onConfirm={() => { save.mutate({ mode: 'live' }); setConfirmLive(false); }} onCancel={() => setConfirmLive(false)} />
    </section>
  );
}
