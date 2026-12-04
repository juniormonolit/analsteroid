'use client';
// «Оргструктура логистики» — кто что видит в канбане запросов логистам (спека v2, п. 5). Для руководителя логистики /
// админа (API отдаёт 403 остальным). Дерево руководитель → логисты → проекты, люди с поиском, проекты, ручные правки и
// расхождения посева. Посев — «Подтянуть из Битрикса» (отделы «Отдел снабжения» + участники 29 проектов), ручное главнее.
// Встраивание: <OrgSettings /> в настройки канбана (оркестратор). Своя прокрутка не нужна — компонент тянется по высоте.
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, RefreshCw, Search, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { SearchSelect } from '@/components/ui/SearchSelect';
import type { OrgPerson, OrgProject, OrgResponse } from '../../engine/org/contract';
import { MANUAL_STATUS_LABEL, ROLE_LABEL } from '../../engine/org/model';
import { ORG_KEY, fmtDate, linkOrigin, matchPerson, seedOrg, useOrg, useOrgEdit, useOrgIndex, type OrgIndex } from './orgApi';
import { OriginBadge, PersonModal } from './PersonModal';

type Tab = 'tree' | 'people' | 'projects' | 'diff';
const TABS: { key: Tab; label: string }[] = [
  { key: 'tree', label: 'Дерево' },
  { key: 'people', label: 'Люди' },
  { key: 'projects', label: 'Проекты' },
  { key: 'diff', label: 'Правки и расхождения' },
];

const BTN = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 text-sm hover:bg-[var(--color-bg-hover)] disabled:opacity-50';
const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base text-[var(--color-text)] sm:text-sm';

export function OrgSettings() {
  const q = useOrg();
  const qc = useQueryClient();
  const ix = useOrgIndex(q.data);
  const [tab, setTab] = useState<Tab>('tree');
  const [search, setSearch] = useState('');
  const [person, setPerson] = useState<string | null>(null);
  const [project, setProject] = useState<number | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedMsg, setSeedMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const runSeed = async () => {
    setSeeding(true); setSeedMsg(null);
    try {
      const r = await seedOrg();
      setSeedMsg(r.skipped
        ? { ok: true, text: 'Посев уже идёт (другой запуск) — обновлю, когда закончится' }
        : { ok: true, text: `Подтянуто: людей ${r.people}, связей ${r.links}` });
      await qc.invalidateQueries({ queryKey: ORG_KEY });
    } catch (e) {
      setSeedMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSeeding(false);
    }
  };

  if (q.isLoading) return <div className="p-4 text-sm text-[var(--color-text-muted)]">Загружаю оргструктуру…</div>;
  if (q.error || !q.data) return <div className="p-4 text-sm text-[var(--color-negative)]">{q.error instanceof Error ? q.error.message : 'Не удалось загрузить'}</div>;
  const data = q.data;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold">Оргструктура логистики</h2>
          <button type="button" className={BTN} onClick={runSeed} disabled={seeding}>
            <RefreshCw size={15} className={seeding ? 'animate-spin' : ''} /> Подтянуть из Битрикса
          </button>
        </div>
        <p className="text-[12px] text-[var(--color-text-muted)]">
          Каждый видит свои задачи, руководитель — задачи подчинённых и их проекты, логист — задачи своих проектов.
          Посев — из отделов Битрикса («Отдел снабжения») и участников проектов снабжения; ручные правки главнее и
          переживают следующий посев. Посев: {fmtDate(data.seed.at)}{data.seed.by ? ` (${data.seed.by})` : ''}
          {data.seed.stats ? ` · людей ${data.seed.stats.people}, связей ${data.seed.stats.links}` : ''}.
        </p>
        {data.seed.error && <p className="text-[12px] text-[var(--color-negative)]">Последний посев не удался: {data.seed.error}</p>}
        {seedMsg && <p className={`text-[12px] ${seedMsg.ok ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-negative)]'}`}>{seedMsg.text}</p>}
        {data.fallback && (
          <p className="rounded-lg border border-[var(--color-border)] p-2 text-[12px]">
            Оргструктура пуста — канбан пока режет видимость по старым очередям. Нажмите «Подтянуть из Битрикса».
          </p>
        )}
      </header>

      <div className="flex min-w-0 flex-wrap gap-1" role="tablist">
        {TABS.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={`min-h-11 rounded-lg px-3 text-sm ${tab === t.key ? 'bg-[var(--color-accent)] text-[var(--color-text-inverse)]' : 'hover:bg-[var(--color-bg-hover)]'}`}>
            {t.label}{t.key === 'diff' && data.manual.length ? ` (${data.manual.length})` : ''}
          </button>
        ))}
      </div>

      {(tab === 'tree' || tab === 'people') && (
        <label className="relative block min-w-0">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск: имя, должность, отдел…"
            className={`${INPUT} pl-9`} aria-label="Поиск по людям" />
        </label>
      )}

      {tab === 'tree' && <TreeView data={data} ix={ix} search={search} onOpen={setPerson} />}
      {tab === 'people' && <PeopleView data={data} search={search} ix={ix} onOpen={setPerson} />}
      {tab === 'projects' && <ProjectsView data={data} ix={ix} onOpen={setProject} />}
      {tab === 'diff' && <DiffView data={data} ix={ix} onOpen={setPerson} />}

      <PersonModal id={person} data={data} ix={ix} onClose={() => setPerson(null)} onOpenPerson={setPerson} />
      <ProjectModal groupId={project} data={data} ix={ix} onClose={() => setProject(null)} onOpenPerson={id => { setProject(null); setPerson(id); }} />
    </div>
  );
}

// ── строка человека ──────────────────────────────────────────────────────────────────────

function PersonLine({ p, ix, onOpen }: { p: OrgPerson; ix: OrgIndex; onOpen: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(p.bitrixId)}
      className="flex min-h-11 w-full min-w-0 flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--color-bg-hover)]">
      <span className="flex w-full min-w-0 flex-wrap items-center gap-1.5">
        <span className={`min-w-0 truncate font-medium ${p.excluded ? 'line-through text-[var(--color-text-muted)]' : ''}`}>{p.name || `#${p.bitrixId}`}</span>
        {p.roles.filter(r => r === 'head' || (r === 'lead' && !p.roles.includes('head'))).map(r => (
          <span key={r} className="rounded bg-[var(--color-accent)]/15 px-1.5 py-0.5 text-[11px] text-[var(--color-accent)]">{r === 'head' ? 'видит всё' : 'руководитель'}</span>
        ))}
        {p.excluded && <span className="text-[11px] text-[var(--color-negative)]">исключён</span>}
        {!p.excluded && !p.roles.length && !p.projects.length && <span className="text-[11px] text-[var(--color-text-muted)]">без роли</span>}
      </span>
      <span className="w-full min-w-0 truncate text-[12px] text-[var(--color-text-muted)]">
        {[p.position, p.projects.length ? p.projects.map(ix.projectName).join(', ') : null].filter(Boolean).join(' · ') || '—'}
      </span>
    </button>
  );
}

// ── дерево ───────────────────────────────────────────────────────────────────────────────

function TreeView({ data, ix, search, onOpen }: { data: OrgResponse; ix: OrgIndex; search: string; onOpen: (id: string) => void }) {
  const { roots, orphans } = useMemo(() => {
    const hasBoss = new Set(data.people.flatMap(p => p.subordinates));
    const inOrg = data.people.filter(p => !p.excluded && (p.roles.length || p.projects.length || p.subordinates.length));
    const roots = inOrg.filter(p => !hasBoss.has(p.bitrixId) && (p.subordinates.length || p.roles.includes('head') || p.roles.includes('lead')))
      .sort((a, b) => Number(b.roles.includes('head')) - Number(a.roles.includes('head')) || b.subordinates.length - a.subordinates.length);
    const orphans = inOrg.filter(p => !hasBoss.has(p.bitrixId) && !roots.includes(p));
    return { roots, orphans };
  }, [data]);

  if (search.trim()) {
    const hits = data.people.filter(p => matchPerson(p, search));
    return <FlatList people={hits} ix={ix} onOpen={onOpen} empty="Никого не нашлось" />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {roots.map(p => <TreeNode key={p.bitrixId} p={p} ix={ix} onOpen={onOpen} depth={0} path={new Set()} />)}
      {orphans.length > 0 && (
        <details className="min-w-0 rounded-lg border border-[var(--color-border)] p-2">
          <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">Без руководителя ({orphans.length})</summary>
          <div className="flex min-w-0 flex-col">{orphans.map(p => <PersonLine key={p.bitrixId} p={p} ix={ix} onOpen={onOpen} />)}</div>
        </details>
      )}
      {!roots.length && !orphans.length && <div className="p-2 text-sm text-[var(--color-text-muted)]">Пока никого — подтяните из Битрикса.</div>}
    </div>
  );
}

function TreeNode({ p, ix, onOpen, depth, path }: { p: OrgPerson; ix: OrgIndex; onOpen: (id: string) => void; depth: number; path: Set<string> }) {
  const [open, setOpen] = useState(depth < 1);
  const kids = p.subordinates.filter(id => !path.has(id)).map(id => ix.people.get(id)).filter((x): x is OrgPerson => !!x && !x.excluded)
    .sort((a, b) => b.subordinates.length - a.subordinates.length || (a.name ?? '').localeCompare(b.name ?? '', 'ru'));
  const next = new Set(path).add(p.bitrixId);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-start gap-1">
        {kids.length ? (
          <button type="button" onClick={() => setOpen(o => !o)} aria-label={open ? 'Свернуть' : 'Развернуть'} aria-expanded={open}
            className="tap-target mt-2.5 shrink-0 rounded p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
            <ChevronRight size={16} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
        ) : <span className="w-5 shrink-0" />}
        <div className="min-w-0 flex-1">
          <PersonLine p={p} ix={ix} onOpen={onOpen} />
        </div>
        {kids.length > 0 && <span className="mt-3 shrink-0 text-[11px] text-[var(--color-text-muted)]">{kids.length}</span>}
      </div>
      {open && kids.length > 0 && (
        <div className="ml-2 min-w-0 border-l border-[var(--color-border)] pl-1 sm:ml-3 sm:pl-2">
          {kids.map(k => <TreeNode key={k.bitrixId} p={k} ix={ix} onOpen={onOpen} depth={depth + 1} path={next} />)}
        </div>
      )}
    </div>
  );
}

function FlatList({ people, ix, onOpen, empty }: { people: OrgPerson[]; ix: OrgIndex; onOpen: (id: string) => void; empty: string }) {
  if (!people.length) return <div className="p-2 text-sm text-[var(--color-text-muted)]">{empty}</div>;
  return <div className="flex min-w-0 flex-col">{people.map(p => <PersonLine key={p.bitrixId} p={p} ix={ix} onOpen={onOpen} />)}</div>;
}

// ── люди ─────────────────────────────────────────────────────────────────────────────────

type PeopleFilter = '' | 'logist' | 'lead' | 'head' | 'none' | 'excluded';
const PEOPLE_FILTERS = [
  { value: 'logist', label: 'Логисты' },
  { value: 'lead', label: 'Руководители логистов' },
  { value: 'head', label: 'Видят всё' },
  { value: 'none', label: 'Без роли (не видят как логисты)' },
  { value: 'excluded', label: 'Исключены вручную' },
];

function PeopleView({ data, search, ix, onOpen }: { data: OrgResponse; search: string; ix: OrgIndex; onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState<PeopleFilter>('');
  const [newId, setNewId] = useState('');
  const edit = useOrgEdit();
  const list = data.people.filter(p => matchPerson(p, search) && (
    filter === '' ? true
      : filter === 'excluded' ? p.excluded
        : filter === 'none' ? !p.excluded && !p.roles.length && !p.projects.length
          : !p.excluded && p.roles.includes(filter)));
  const addId = newId.trim();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SearchSelect options={PEOPLE_FILTERS} value={filter} onChange={v => setFilter(v as PeopleFilter)} allLabel={`Все (${data.people.length})`}
          className="min-h-11 w-full sm:w-72" ariaLabel="Фильтр людей" />
        <span className="text-[12px] text-[var(--color-text-muted)]">найдено {list.length}</span>
      </div>
      <FlatList people={list} ix={ix} onOpen={onOpen} empty="Никого не нашлось" />
      <details className="min-w-0 rounded-lg border border-[var(--color-border)] p-2">
        <summary className="min-h-11 cursor-pointer content-center text-sm">Добавить человека, которого нет в списке</summary>
        <div className="flex min-w-0 flex-col gap-2 pt-2 sm:flex-row sm:items-center">
          <input value={newId} onChange={e => setNewId(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="ID сотрудника в Битриксе"
            className={`${INPUT} sm:w-56`} aria-label="ID сотрудника в Битриксе" />
          <button type="button" className={BTN} disabled={!addId || edit.busy}
            onClick={async () => { await edit.send({ kind: 'role', subject: addId, object: 'logist', effect: 'grant' }); setNewId(''); onOpen(addId); }}>
            Добавить логистом
          </button>
        </div>
        <p className="pt-1 text-[12px] text-[var(--color-text-muted)]">Имя и должность подтянутся при следующем посеве.</p>
        {edit.error && <p className="text-[12px] text-[var(--color-negative)]">{edit.error}</p>}
      </details>
    </div>
  );
}

// ── проекты ──────────────────────────────────────────────────────────────────────────────

function ProjectsView({ data, ix, onOpen }: { data: OrgResponse; ix: OrgIndex; onOpen: (g: number) => void }) {
  return (
    <div className="scroll-x min-w-0">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] text-left text-[12px] text-[var(--color-text-muted)]">
            <th className="px-2 py-2 font-normal">Проект</th>
            <th className="px-2 py-2 font-normal">Логисты проекта</th>
            <th className="px-2 py-2 text-right font-normal">Кол-во</th>
          </tr>
        </thead>
        <tbody>
          {data.projects.map(p => (
            <tr key={p.groupId} onClick={() => onOpen(p.groupId)} className="cursor-pointer border-b border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]">
              <td className="px-2 py-2 align-top">
                <button type="button" className="min-h-11 text-left font-medium" onClick={e => { e.stopPropagation(); onOpen(p.groupId); }}>{p.name}</button>
                {!p.active && <span className="ml-1 text-[11px] text-[var(--color-text-muted)]">выключен</span>}
              </td>
              <td className="px-2 py-2 align-top text-[12px]">
                {p.logists.length ? p.logists.map(ix.name).join(', ') : <span className="text-[var(--color-negative)]">нет логиста</span>}
              </td>
              <td className="px-2 py-2 text-right align-top tabular-nums">{p.logists.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!data.projects.length && <div className="p-2 text-sm text-[var(--color-text-muted)]">Проектов нет — сначала посев очередей из Панели снабжения.</div>}
    </div>
  );
}

function ProjectModal({ groupId, data, ix, onClose, onOpenPerson }: {
  groupId: number | null; data: OrgResponse; ix: OrgIndex; onClose: () => void; onOpenPerson: (id: string) => void;
}) {
  const edit = useOrgEdit();
  const p: OrgProject | undefined = groupId == null ? undefined : data.projects.find(x => x.groupId === groupId);
  if (groupId == null || !p) return null;
  const g = String(groupId);
  const denied = data.manual.filter(l => l.kind === 'project' && l.object === g && l.effect === 'deny').map(l => l.subject);
  const rows = [...new Set([...p.logists, ...denied])].sort((a, b) => ix.name(a).localeCompare(ix.name(b), 'ru'));
  const leads = data.people.filter(x => !x.excluded && !x.sees.all && x.sees.groupIds.includes(groupId) && !p.logists.includes(x.bitrixId));
  const options = data.people.filter(x => !x.excluded && !p.logists.includes(x.bitrixId))
    .sort((a, b) => Number(b.roles.includes('logist')) - Number(a.roles.includes('logist')))
    .map(x => ({ value: x.bitrixId, label: x.name || `#${x.bitrixId}`, hint: x.position, group: x.roles.includes('logist') ? 'Логисты' : 'Остальные' }));
  return (
    <Modal open onOpenChange={o => { if (!o) onClose(); }} title={p.name} desktopWidth="sm:max-w-lg">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <p className="text-[12px] text-[var(--color-text-muted)]">Логисты проекта видят все его задачи. Проект Битрикса #{groupId}.</p>
        {edit.error && <p className="text-[12px] text-[var(--color-negative)]">{edit.error}</p>}
        <ul className="flex min-w-0 flex-col gap-1">
          {rows.map(id => {
            const origin = linkOrigin(ix, 'project', id, g);
            return (
              <li key={id} className="flex min-w-0 items-center gap-2">
                <button type="button" onClick={() => onOpenPerson(id)}
                  className={`min-h-11 min-w-0 flex-1 truncate text-left hover:underline ${origin === 'denied' ? 'text-[var(--color-text-muted)] line-through' : ''}`}>{ix.name(id)}</button>
                <OriginBadge origin={origin} />
                {origin === 'denied' ? (
                  <button type="button" disabled={edit.busy} onClick={() => edit.toggle(ix, 'project', id, g, true)}
                    className="min-h-11 shrink-0 rounded-lg px-2 text-[12px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">вернуть</button>
                ) : (
                  <button type="button" disabled={edit.busy} aria-label="Убрать из проекта" onClick={() => edit.toggle(ix, 'project', id, g, false)}
                    className="tap-target shrink-0 rounded p-1 text-[var(--color-text-muted)] hover:text-[var(--color-negative)]"><X size={14} /></button>
                )}
              </li>
            );
          })}
          {!rows.length && <li className="text-[12px] text-[var(--color-negative)]">Нет логиста — задачи проекта видят только их участники и руководство.</li>}
        </ul>
        <SearchSelect options={options} value="" placeholder="+ добавить логиста" searchPlaceholder="Найти сотрудника…" disabled={edit.busy}
          className="min-h-11 w-full" ariaLabel="Добавить логиста в проект"
          onChange={v => { if (v) void edit.send({ kind: 'project', subject: v, object: g, effect: 'grant' }); }} />
        {leads.length > 0 && (
          <p className="text-[12px] text-[var(--color-text-muted)]">Через подчинённых проект видят: {leads.map(x => x.name || `#${x.bitrixId}`).join(', ')}.</p>
        )}
      </div>
    </Modal>
  );
}

// ── правки и расхождения ────────────────────────────────────────────────────────────────

const KIND_TEXT = { role: 'роль', project: 'проект', logist: 'подчинённый' } as const;

function DiffView({ data, ix, onOpen }: { data: OrgResponse; ix: OrgIndex; onOpen: (id: string) => void }) {
  const edit = useOrgEdit();
  const d = data.seed.diagnostics;
  const objText = (kind: string, object: string) =>
    kind === 'project' ? ix.projectName(+object) : kind === 'logist' ? ix.name(object)
      : object === '*' ? 'весь человек' : ROLE_LABEL[object as keyof typeof ROLE_LABEL] ?? object;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section className="flex min-w-0 flex-col gap-2">
        <h3 className="text-sm font-semibold">Ручные правки ({data.manual.length})</h3>
        {edit.error && <p className="text-[12px] text-[var(--color-negative)]">{edit.error}</p>}
        {data.manual.length === 0 ? <p className="text-[12px] text-[var(--color-text-muted)]">Нет — всё как в Битриксе.</p> : (
          <div className="scroll-x min-w-0">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] text-left text-[12px] text-[var(--color-text-muted)]">
                  <th className="px-2 py-2 font-normal">Кто</th>
                  <th className="px-2 py-2 font-normal">Правка</th>
                  <th className="px-2 py-2 font-normal">С Битриксом</th>
                  <th className="px-2 py-2 font-normal">Автор</th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {data.manual.map(l => (
                  <tr key={`${l.kind}|${l.subject}|${l.object}`} className="border-b border-[var(--color-border)] align-top">
                    <td className="px-2 py-2"><button type="button" className="min-h-11 text-left hover:underline" onClick={() => onOpen(l.subject)}>{ix.name(l.subject)}</button></td>
                    <td className="px-2 py-2">
                      <span className={l.effect === 'deny' ? 'text-[var(--color-negative)]' : 'text-[var(--color-positive,inherit)]'}>{l.effect === 'deny' ? 'снять' : 'дать'}</span>
                      {' '}{KIND_TEXT[l.kind]}: {objText(l.kind, l.object)}
                      {l.reason && <div className="text-[12px] text-[var(--color-text-muted)]">{l.reason}</div>}
                    </td>
                    <td className="px-2 py-2 text-[12px]">{l.status ? MANUAL_STATUS_LABEL[l.status] : ''}</td>
                    <td className="px-2 py-2 text-[12px] text-[var(--color-text-muted)]">{l.createdBy ?? '—'}<br />{fmtDate(l.createdAt)}</td>
                    <td className="px-2 py-2 text-right">
                      <button type="button" disabled={edit.busy} onClick={() => edit.send({ kind: l.kind, subject: l.subject, object: l.object, effect: 'clear' })}
                        className="min-h-11 rounded-lg px-2 text-[12px] hover:bg-[var(--color-bg-hover)] disabled:opacity-50">убрать</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="flex min-w-0 flex-col gap-2 text-sm">
        <h3 className="text-sm font-semibold">Расхождения посева</h3>
        {!d ? <p className="text-[12px] text-[var(--color-text-muted)]">Посева ещё не было.</p> : (
          <ul className="flex min-w-0 list-disc flex-col gap-2 pl-5 text-[13px]">
            <li>Корень: {d.rootDepts.join(', ') || '—'}, отделов в поддереве: {d.supplyDepts}.</li>
            {d.projectsUnread.length > 0 && <li className="text-[var(--color-negative)]">Битрикс не отдал участников: {d.projectsUnread.join('; ')}</li>}
            <li>Проекты без логиста: {d.projectsWithoutLogist.length ? d.projectsWithoutLogist.map(ix.projectName).join(', ') : 'нет'}</li>
            <li>Отделы снабжения, не совпавшие по названию с проектом (их люди получают проекты только через участие в проекте):{' '}
              {d.deptsWithoutProject.length ? d.deptsWithoutProject.join(', ') : 'нет'}</li>
            <li>Участники проектов не из снабжения и без логистской должности — не логисты ({d.membersNotLogist.length}):{' '}
              {d.membersNotLogist.map((m, i) => (
                <span key={m.bitrixId}>{i ? ', ' : ''}<button type="button" className="hover:underline" onClick={() => onOpen(m.bitrixId)}>{ix.name(m.bitrixId)}</button></span>
              ))}</li>
            <li>В отделе снабжения, но без роли — курьеры, склад и т.п. ({d.supplyPeopleWithoutRole.length}):{' '}
              {d.supplyPeopleWithoutRole.map((id, i) => (
                <span key={id}>{i ? ', ' : ''}<button type="button" className="hover:underline" onClick={() => onOpen(id)}>{ix.name(id)}</button></span>
              ))}</li>
          </ul>
        )}
      </section>
    </div>
  );
}
