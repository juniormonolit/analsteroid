'use client';
// Настройки канбана запросов логистам v2 (?modal=settings, только canManageLogistKanban): оргструктура логистики
// (кто что видит — OrgSettings сессии «Оргструктура») и ссылка на шаблоны ответов. Блоки черновика 19.11 (робот на
// стадиях, веса приоритета, очереди со своей маршрутизацией — SettingsDrawer) из интерфейса убраны решением 04.12:
// запросы создаёт бизнес-процесс Битрикса, видимость — оргструктура. Файлы черновика удалит сессия уборки.
// «Стоимость заезда к поставщику» (21.12) — для вариантов закупки в блоке «Поставщики и закупки»; меняет только суперадмин (владелец).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Truck } from 'lucide-react';
import type { SupplierSettingsResponse } from '../../engine/suppliers/contract';
import { LOGIST_V2_KEY, LogistV2Error, V2, v2Fetch } from './api';
import { Drawer } from '@/components/ui/Drawer';
import { OrgSettings } from '../org/OrgSettings';

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  return (
    <Drawer open onOpenChange={o => { if (!o) onClose(); }} title="Настройки канбана логиста" desktopWidth="sm:max-w-[960px]">
      <div className="flex min-w-0 flex-col gap-4">
        <section className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
          <FileText size={18} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
          <div className="min-w-0 flex-1 basis-60">
            <div className="text-sm font-semibold text-[var(--color-text)]">Шаблоны ответов</div>
            <p className="text-[12.5px] text-[var(--color-text-muted)]">Общие — для всех логистов (или отдельных проектов), личные — у каждого логиста свои. Вид «вопрос менеджеру» и «результат».</p>
          </div>
          <Link href="/logist-kanban/templates" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)]">
            Открыть шаблоны
          </Link>
        </section>
        <TripCostSetting />
        <section className="flex min-w-0 flex-col gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-text)]">Оргструктура логистики — кто что видит</h3>
            <p className="text-[12.5px] text-[var(--color-text-muted)]">Логист видит свои задачи, руководитель логистов — задачи подчинённых и свои проекты целиком. Посев из Битрикса, ручные правки главнее.</p>
          </div>
          <OrgSettings />
        </section>
      </div>
    </Drawer>
  );
}

const SETTINGS_URL = `${V2}/suppliers/settings`;

/** Стоимость заезда к поставщику: каждый лишний поставщик в варианте закупки — + столько к чеку (владелец 21.12). */
function TripCostSetting() {
  const qc = useQueryClient();
  const q = useQuery<SupplierSettingsResponse, LogistV2Error>({
    queryKey: [LOGIST_V2_KEY, 'suppliers-settings'],
    queryFn: () => v2Fetch<SupplierSettingsResponse>(SETTINGS_URL),
  });
  const [value, setValue] = useState('');
  useEffect(() => { if (q.data) setValue(String(q.data.tripCost)); }, [q.data]);
  const save = useMutation<SupplierSettingsResponse, LogistV2Error, number>({
    mutationFn: tripCost => v2Fetch<SupplierSettingsResponse>(SETTINGS_URL, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tripCost }),
    }),
    onSuccess: d => {
      qc.setQueryData([LOGIST_V2_KEY, 'suppliers-settings'], d);
      void qc.invalidateQueries({ queryKey: [LOGIST_V2_KEY, 'suppliers'] });
    },
  });
  const num = Number(value.replace(/\s/g, ''));
  const valid = value.trim() !== '' && Number.isFinite(num) && num >= 0 && num <= 1_000_000;
  const dirty = !!q.data && valid && Math.round(num) !== q.data.tripCost;
  const canEdit = !!q.data?.canEdit;
  return (
    <section className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3">
      <Truck size={18} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
      <div className="min-w-0 flex-1 basis-60">
        <div className="text-sm font-semibold text-[var(--color-text)]">Стоимость заезда к поставщику, ₽</div>
        <p className="text-[12.5px] text-[var(--color-text-muted)]">
          Варианты закупки в окне запроса: каждый поставщик в варианте — плюс столько к чеку. Поэтому «всё у одного» выигрывает,
          пока сборка не дешевле на большую сумму.{q.data && !canEdit ? ' Меняет только администратор.' : ''}
        </p>
        {q.error && <p className="text-[12.5px] text-[var(--color-negative)]">{q.error.message}</p>}
        {save.error && <p className="text-[12.5px] text-[var(--color-negative)]">{save.error.message}</p>}
      </div>
      {q.data && (canEdit ? (
        <form className="flex min-w-0 items-center gap-2" onSubmit={e => { e.preventDefault(); if (dirty) save.mutate(Math.round(num)); }}>
          <input type="text" inputMode="numeric" aria-label="Стоимость заезда, ₽" value={value} onChange={e => setValue(e.target.value)}
            className={`min-h-11 w-28 rounded-lg border bg-[var(--color-bg)] px-2 text-base tabular-nums sm:text-sm ${valid ? 'border-[var(--color-border)]' : 'border-[var(--color-negative)]'}`} />
          <button type="submit" disabled={!dirty || save.isPending}
            className="inline-flex min-h-11 items-center rounded-lg bg-[var(--color-accent)] px-3 text-sm font-medium text-[var(--color-text-inverse)] disabled:opacity-50">
            {save.isPending ? 'Сохраняю…' : save.isSuccess && !dirty ? 'Сохранено' : 'Сохранить'}
          </button>
        </form>
      ) : (
        <span className="text-sm font-semibold tabular-nums">{q.data.tripCost.toLocaleString('ru-RU')} ₽</span>
      ))}
    </section>
  );
}
