'use client';

import { SearchSelect } from '@/components/ui/SearchSelect';
import { DISMISSAL_KIND_LABELS, type DismissalKind } from '../../types';
import { fmtNum, plural, ruleOf } from '../planMath';
import { PanelCard, Segment } from '../RecipientPanel';
import { StepLayout, WizardFooter } from '../StepLayout';
import { WarnBox, card } from '../shared';
import type { WizardCtx } from '../wizardCtx';

// Шаг «Логистика» (v6, 19.12): запросы логисту «в работе» у уволенного — другому логисту; членство в очередях — убрать.
// Показывается, только если на уволенном что-то есть в канбане логистов. Это записи Монолитики, не Битрикса:
// исполняет тот же воркер, журнал и отчёт прогона — как у остальных строк.

const PANEL = 'w-[400px] max-w-[calc(100vw-16px)]';

export function StepLogist({ ctx }: { ctx: WizardCtx }) {
  const reqs = ctx.items.filter(i => i.kind === 'logist_request');
  const queues = ctx.items.filter(i => i.kind === 'logist_queue');
  const reqRule = ruleOf(ctx.plan, 'logist_request');
  const qRule = ruleOf(ctx.plan, 'logist_queue');
  const target = reqRule.targets[0] ?? null;
  const n = ctx.steps.findIndex(s => s.key === 'logist') + 1;
  const opts = target && !ctx.logists.some(o => o.value === String(target))
    ? [{ value: String(target), label: ctx.nameOf(target), hint: 'выбран ранее' }, ...ctx.logists]
    : ctx.logists;

  return (
    <StepLayout title={`${n}. Логистика`} subtitle="Что у него в канбане логистов: запросы в работе — другому логисту, членство в очередях — убрать. Это записи Монолитики, не Битрикса."
      footer={plaque => <WizardFooter ctx={ctx} plaque={plaque} />}>
      <div className="flex max-w-[960px] flex-col gap-3">
        {reqs.length > 0 && (
          <section className={card}>
            <div className="flex flex-col gap-2 p-3 sm:p-4">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{DISMISSAL_KIND_LABELS.logist_request}</h3>
                <span className="text-xs tabular-nums text-[var(--color-text-muted)]">{fmtNum(reqs.length)}</span>
              </div>
              <p className="text-xs text-[var(--color-text-muted)]">Запросы, которые он взял в работу. Передадим одному логисту — по умолчанию руководитель его очереди или руководитель логистики.</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="sm:w-[280px]">
                  <Segment label="Запросы в работе: что делать" value={reqRule.action} options={[{ value: 'transfer', label: 'Передать' }, { value: 'skip', label: 'Не трогать' }]}
                    onChange={v => ctx.setRule('logist_request', { action: v as 'transfer' | 'skip' })} />
                </div>
                {reqRule.action === 'transfer' && (
                  <SearchSelect options={opts} value={target ? String(target) : ''} onChange={v => ctx.setRule('logist_request', { targets: v ? [Number(v)] : [] })}
                    searchable placeholder={ctx.logistsReady ? 'Кому из логистов?' : 'Загружаю логистов…'} disabled={!ctx.logistsReady}
                    searchPlaceholder="Имя логиста…" ariaLabel="Кому передать запросы" className={`w-full sm:w-[300px] ${!target ? 'border-[var(--color-negative)]' : ''}`} panelClassName={PANEL} />
                )}
              </div>
              {reqRule.action === 'transfer' && !target && <WarnBox>Выберите логиста — без получателя запросы остаться не могут.</WarnBox>}
            </div>
            <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
              {reqs.map(it => <Row key={it.key} ctx={ctx} title={it.title} sub={it.subtitle} kind="logist_request" itemKey={it.key} />)}
            </ul>
          </section>
        )}
        {queues.length > 0 && (
          <section className={card}>
            <div className="flex flex-col gap-2 p-3 sm:p-4">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{DISMISSAL_KIND_LABELS.logist_queue}</h3>
                <span className="text-xs tabular-nums text-[var(--color-text-muted)]">{fmtNum(queues.length)} {plural(queues.length, ['очередь', 'очереди', 'очередей'])}</span>
              </div>
              <p className="text-xs text-[var(--color-text-muted)]">Новые запросы в эти очереди ему больше назначаться не должны. Если он руководитель очереди — роль уходит вместе с ним.</p>
              <div className="sm:w-[280px]">
                <Segment label="Очереди: что делать" value={qRule.action} options={[{ value: 'remove', label: 'Убрать' }, { value: 'skip', label: 'Не трогать' }]}
                  onChange={v => ctx.setRule('logist_queue', { action: v as 'remove' | 'skip' })} />
              </div>
            </div>
            <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
              {queues.map(it => <Row key={it.key} ctx={ctx} title={it.title} sub={it.subtitle} kind="logist_queue" itemKey={it.key} />)}
            </ul>
          </section>
        )}
      </div>
    </StepLayout>
  );
}

function Row({ ctx, title, sub, kind, itemKey }: { ctx: WizardCtx; title: string; sub: string | null; kind: DismissalKind; itemKey: string }) {
  const r = ctx.resolved.get(itemKey);
  const outcome = r?.action === 'transfer' ? `→ ${r.target != null ? ctx.nameOf(r.target) : 'не выбрано'}` : r?.action === 'remove' ? 'уберём из очереди' : 'не трогаем';
  return (
    <li className="flex flex-col gap-0.5 px-3 py-2 sm:px-4">
      <span className="min-w-0 break-words text-sm text-[var(--color-text)]">{title}</span>
      <span className="flex flex-wrap gap-x-2 text-xs text-[var(--color-text-muted)]">
        {sub && <span>{sub}</span>}
        <span className={r?.action === 'transfer' && r.target == null ? 'text-[var(--color-negative)]' : ''} data-kind={kind}>{outcome}</span>
      </span>
    </li>
  );
}
