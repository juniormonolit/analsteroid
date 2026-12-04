'use client';
// Клиент API оргструктуры логистики + общие помощники экрана (ключи связей, переключение «дать/снять» с учётом посева).
import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrgLinkView, OrgOverrideBody, OrgPerson, OrgResponse, OrgSeedResponse } from '../../engine/org/contract';
import type { LinkKind } from '../../engine/org/model';

export const ORG_KEY = ['logist-org'] as const;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: 'no-store', ...init });
  const j = await r.json().catch(() => ({})) as { error?: string } & T;
  if (!r.ok) throw new Error(j.error || `Ошибка ${r.status}`);
  return j;
}
const post = <T,>(url: string, body: unknown) =>
  call<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const useOrg = () => useQuery({ queryKey: ORG_KEY, queryFn: () => call<OrgResponse>('/api/logist-kanban/org') });

export const seedOrg = () => post<OrgSeedResponse>('/api/logist-kanban/org/seed', {});

const key = (kind: LinkKind, subject: string, object: string) => `${kind}|${subject}|${object}`;

export interface OrgIndex {
  people: Map<string, OrgPerson>;
  projects: Map<number, string>;
  seed: Set<string>;
  manual: Map<string, OrgLinkView>;
  name: (id: string) => string;
  projectName: (g: number) => string;
}

export function useOrgIndex(data: OrgResponse | undefined): OrgIndex {
  return useMemo(() => {
    const people = new Map((data?.people ?? []).map(p => [p.bitrixId, p]));
    const projects = new Map((data?.projects ?? []).map(p => [p.groupId, p.name]));
    return {
      people, projects,
      seed: new Set((data?.seedLinks ?? []).map(l => key(l.kind, l.subject, l.object))),
      manual: new Map((data?.manual ?? []).map(l => [key(l.kind, l.subject, l.object), l])),
      name: (id: string) => people.get(id)?.name || `сотрудник #${id}`,
      projectName: (g: number) => projects.get(g) || `проект #${g}`,
    };
  }, [data]);
}

/** Откуда связь: из Битрикса, добавлена руками, снята руками (перекрывает Битрикс). */
export function linkOrigin(ix: OrgIndex, kind: LinkKind, subject: string, object: string): 'bitrix' | 'manual' | 'denied' | null {
  const m = ix.manual.get(key(kind, subject, object));
  if (m?.effect === 'deny') return 'denied';
  if (m?.effect === 'grant' && !ix.seed.has(key(kind, subject, object))) return 'manual';
  return ix.seed.has(key(kind, subject, object)) ? 'bitrix' : m ? 'manual' : null;
}

/** Ручная правка с минимальным следом: включить/выключить связь так, чтобы не плодить лишних правок
 *  (выключить ручное добавление = убрать правку; включить снятое с Битрикса = убрать запрет). */
export function useOrgEdit() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = useCallback(async (body: OrgOverrideBody) => {
    setBusy(true); setError(null);
    try {
      await post<{ ok: true }>('/api/logist-kanban/org/override', body);
      await qc.invalidateQueries({ queryKey: ORG_KEY });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [qc]);
  const toggle = useCallback((ix: OrgIndex, kind: LinkKind, subject: string, object: string, on: boolean) => {
    const k = key(kind, subject, object);
    const m = ix.manual.get(k);
    const seedHas = ix.seed.has(k);
    if (on) return send({ kind, subject, object, effect: m?.effect === 'deny' && seedHas ? 'clear' : 'grant' });
    return send({ kind, subject, object, effect: m?.effect === 'grant' && !seedHas ? 'clear' : 'deny' });
  }, [send]);
  return { send, toggle, busy, error };
}

export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

/** Поиск по людям: имя, должность, отделы, id; без регистра, ё = е. */
export function matchPerson(p: OrgPerson, q: string): boolean {
  const n = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
  const needle = n(q.trim());
  if (!needle) return true;
  return n([p.name ?? '', p.position ?? '', p.bitrixId, ...p.deptNames].join(' ')).includes(needle);
}
