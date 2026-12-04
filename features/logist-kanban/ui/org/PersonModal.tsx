'use client';
// Карточка человека в оргструктуре логистики: роли, свои проекты, подчинённые, «что видит», исключение целиком.
// Каждая связь подписана источником (Битрикс / вручную / снято вручную); переключение — ручная правка поверх посева.
import { X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { OrgResponse } from '../../engine/org/contract';
import { ROLE_LABEL, type LinkKind, type OrgRole } from '../../engine/org/model';
import { linkOrigin, useOrgEdit, type OrgIndex } from './orgApi';

const ORIGIN_LABEL = { bitrix: 'Битрикс', manual: 'вручную', denied: 'снято вручную' } as const;

export function OriginBadge({ origin }: { origin: keyof typeof ORIGIN_LABEL | null }) {
  if (!origin) return null;
  const cls = origin === 'bitrix'
    ? 'bg-[var(--color-bg-hover)] text-[var(--color-text-muted)]'
    : origin === 'manual' ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]' : 'bg-[var(--color-negative)]/15 text-[var(--color-negative)]';
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${cls}`}>{ORIGIN_LABEL[origin]}</span>;
}

const ROLES: OrgRole[] = ['logist', 'lead', 'head'];

export function PersonModal({ id, data, ix, onClose, onOpenPerson }: {
  id: string | null; data: OrgResponse; ix: OrgIndex; onClose: () => void; onOpenPerson: (id: string) => void;
}) {
  const edit = useOrgEdit();
  const p = id ? ix.people.get(id) : undefined;
  if (!id || !p) return null;

  // связи вида kind у этого человека: итоговые + снятые вручную (чтобы можно было вернуть)
  const objectsOf = (kind: LinkKind, effective: string[]) => {
    const out = new Set(effective);
    for (const l of data.manual) if (l.kind === kind && l.subject === id && l.effect === 'deny') out.add(l.object);
    return [...out];
  };
  const projects = objectsOf('project', p.projects.map(String)).sort((a, b) => ix.projectName(+a).localeCompare(ix.projectName(+b), 'ru'));
  const subs = objectsOf('logist', p.subordinates).sort((a, b) => ix.name(a).localeCompare(ix.name(b), 'ru'));
  const excludedManual = ix.manual.get(`role|${id}|*`);
  const bosses = data.people.filter(x => x.subordinates.includes(id));

  const projectOptions = data.projects.filter(x => !p.projects.includes(x.groupId))
    .map(x => ({ value: String(x.groupId), label: x.name, hint: x.logists.length ? `логистов: ${x.logists.length}` : 'нет логиста' }));
  const subOptions = data.people.filter(x => x.bitrixId !== id && !p.subordinates.includes(x.bitrixId) && !x.excluded)
    .map(x => ({ value: x.bitrixId, label: x.name || `#${x.bitrixId}`, hint: [x.position, x.roles.map(r => ROLE_LABEL[r]).join(', ')].filter(Boolean).join(' · ') }));

  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={p.name || `Сотрудник #${id}`} desktopWidth="sm:max-w-xl">
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        <div className="min-w-0 text-[12px] text-[var(--color-text-muted)]">
          <div>{p.position || 'должность не указана'} · id {id}{p.active ? '' : ' · нет в последнем посеве'}</div>
          {p.deptNames.map(d => <div key={d} className="truncate">{d}</div>)}
          {bosses.length > 0 && (
            <div className="mt-1">Руководитель: {bosses.map((b, i) => (
              <span key={b.bitrixId}>{i ? ', ' : ''}<button type="button" className="underline" onClick={() => onOpenPerson(b.bitrixId)}>{b.name || `#${b.bitrixId}`}</button></span>
            ))}</div>
          )}
        </div>

        {edit.error && <div className="text-[12px] text-[var(--color-negative)]">{edit.error}</div>}

        {p.excluded ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--color-negative)] p-2">
            <span className="min-w-0 flex-1">Исключён из оргструктуры вручную — ничего не видит как логист, посев его не вернёт.</span>
            <button type="button" disabled={edit.busy} onClick={() => edit.send({ kind: 'role', subject: id, object: '*', effect: 'clear' })}
              className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 hover:bg-[var(--color-bg-hover)] disabled:opacity-50">Вернуть</button>
          </div>
        ) : (
          <>
            <section className="flex min-w-0 flex-col gap-2">
              <h3 className="text-sm font-semibold">Роли</h3>
              <div className="flex min-w-0 flex-wrap gap-2">
                {ROLES.map(r => {
                  const on = p.roles.includes(r);
                  const origin = linkOrigin(ix, 'role', id, r);
                  return (
                    <button key={r} type="button" disabled={edit.busy} aria-pressed={on}
                      onClick={() => edit.toggle(ix, 'role', id, r, !on)}
                      className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 disabled:opacity-50 ${on
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'}`}>
                      <span>{on ? '✓ ' : ''}{ROLE_LABEL[r]}</span>
                      <OriginBadge origin={origin} />
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="flex min-w-0 flex-col gap-2">
              <h3 className="text-sm font-semibold">Свои проекты <span className="font-normal text-[var(--color-text-muted)]">— задачи проекта видны целиком</span></h3>
              {projects.length === 0 && <div className="text-[12px] text-[var(--color-text-muted)]">нет</div>}
              <ul className="flex min-w-0 flex-col gap-1">
                {projects.map(g => {
                  const origin = linkOrigin(ix, 'project', id, g);
                  return (
                    <li key={g} className="flex min-w-0 items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate ${origin === 'denied' ? 'text-[var(--color-text-muted)] line-through' : ''}`}>{ix.projectName(+g)}</span>
                      <OriginBadge origin={origin} />
                      <ToggleButton denied={origin === 'denied'} busy={edit.busy}
                        onClick={() => edit.toggle(ix, 'project', id, g, origin === 'denied')} />
                    </li>
                  );
                })}
              </ul>
              <SearchSelect options={projectOptions} value="" placeholder="+ дать проект" searchPlaceholder="Найти проект…"
                disabled={edit.busy} className="min-h-11 w-full sm:w-80" ariaLabel="Дать проект"
                onChange={v => { if (v) void edit.send({ kind: 'project', subject: id, object: v, effect: 'grant' }); }} />
            </section>

            <section className="flex min-w-0 flex-col gap-2">
              <h3 className="text-sm font-semibold">Подчинённые <span className="font-normal text-[var(--color-text-muted)]">— их задачи и проекты видны</span></h3>
              {subs.length === 0 && <div className="text-[12px] text-[var(--color-text-muted)]">нет</div>}
              <ul className="flex min-w-0 flex-col gap-1">
                {subs.map(s => {
                  const origin = linkOrigin(ix, 'logist', id, s);
                  return (
                    <li key={s} className="flex min-w-0 items-center gap-2">
                      <button type="button" onClick={() => onOpenPerson(s)}
                        className={`min-w-0 flex-1 truncate text-left hover:underline ${origin === 'denied' ? 'text-[var(--color-text-muted)] line-through' : ''}`}>{ix.name(s)}</button>
                      <OriginBadge origin={origin} />
                      <ToggleButton denied={origin === 'denied'} busy={edit.busy}
                        onClick={() => edit.toggle(ix, 'logist', id, s, origin === 'denied')} />
                    </li>
                  );
                })}
              </ul>
              <SearchSelect options={subOptions} value="" placeholder="+ добавить подчинённого" searchPlaceholder="Найти сотрудника…"
                disabled={edit.busy} className="min-h-11 w-full sm:w-80" ariaLabel="Добавить подчинённого"
                onChange={v => { if (v) void edit.send({ kind: 'logist', subject: id, object: v, effect: 'grant' }); }} />
            </section>

            <section className="flex min-w-0 flex-col gap-1 rounded-lg bg-[var(--color-bg-hover)] p-2 text-[12px]">
              <div className="font-semibold">Что видит в канбане (по оргструктуре)</div>
              {p.sees.all ? <div>Все задачи всех проектов.</div> : (
                <>
                  <div>Свои задачи (исполнитель, постановщик, соисполнитель, наблюдатель).</div>
                  <div>Проекты целиком: {p.sees.groupIds.length ? p.sees.groupIds.map(ix.projectName).join(', ') : 'нет'}.</div>
                  <div>Задачи логистов: {p.sees.logistIds.length ? p.sees.logistIds.map(ix.name).join(', ') : 'только свои'}.</div>
                </>
              )}
              <div className="text-[var(--color-text-muted)]">Админ и руководитель логистики по правам приложения видят всё независимо от этого. Менеджеры и РОПы — по иерархии продаж.</div>
            </section>

            <div className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-[var(--color-border)] pt-3">
              <button type="button" disabled={edit.busy}
                onClick={() => edit.send({ kind: 'role', subject: id, object: '*', effect: 'deny', reason: excludedManual?.reason ?? null })}
                className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-[var(--color-negative)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
                Исключить из оргструктуры
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function ToggleButton({ denied, busy, onClick }: { denied: boolean; busy: boolean; onClick: () => void }) {
  return denied ? (
    <button type="button" disabled={busy} onClick={onClick}
      className="min-h-11 shrink-0 rounded-lg px-2 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50">вернуть</button>
  ) : (
    <button type="button" disabled={busy} onClick={onClick} aria-label="Снять"
      className="tap-target shrink-0 rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-negative)] disabled:opacity-50">
      <X size={14} />
    </button>
  );
}
