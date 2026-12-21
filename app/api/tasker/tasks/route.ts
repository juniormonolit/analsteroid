// Задачник: список задач (доска / неделя / сегодня) и создание задач (TASKER_SPEC.md, контракт API).
import { NextRequest, NextResponse } from 'next/server';
import { permError } from '@/lib/auth/perms';
import { taskerAuth, intParam, ymdParam } from '@/features/tasker/engine/http';
import { listSessions, listTasks } from '@/features/tasker/engine/repo';
import { createTasks } from '@/features/tasker/engine/create';
import { withBoardExtras } from '@/features/tasker/engine/board';
import { errorResponse } from '@/features/tasker/engine/config';
import { filterTasksByQuery } from '@/features/tasker/engine/search';
import { getTrainingActor, listEnrollments } from '@/features/tasker/trainings/engine';
import { listMeetings } from '@/features/tasker/meetings/engine/store';
import type { TaskerTasksQuery, TaskerTasksResponse, TaskerView } from '@/features/tasker/types';
import { parseDoneDays } from '@/features/tasker/doneWindow';
import { loadSettings } from '@/features/tasker/engine/config';
import { logTaskerCreated } from '@/lib/activity/services';
import { analyticsDb } from '@/lib/db/clients';

/** Команда РОПа (собрание 30.11 п.7): активные менеджеры по оргструктуре + менеджеры его задач. */
async function teamOfRop(ropId: number, taskManagers: number[]): Promise<number[]> {
  const r = await analyticsDb().query<{ m: string }>(
    `SELECT DISTINCT manager_bitrix_user_id AS m FROM sa.org_resolved_hierarchy WHERE rop_bitrix_user_id = $1 AND is_active`, [String(ropId)],
  ).catch(e => { console.warn('[tasker] команда РОПа:', e instanceof Error ? e.message : e); return { rows: [] as { m: string }[] }; });
  return [...new Set([...r.rows.map(x => Number(x.m)), ...taskManagers])].filter(n => Number.isInteger(n) && n > 0 && n !== ropId);
}

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const sp = req.nextUrl.searchParams;
  const view = (['board', 'week', 'today'] as const).includes(sp.get('view') as TaskerView) ? sp.get('view') as TaskerView : 'board';
  const mine = sp.get('mine');
  // ?ids=1,2 — конкретные задачи без окна доски (вкладка «Аналитика» открывает задачу, которой нет на доске:
  // итог старше 60 дней). Видимость — та же (visibilitySql в listTasks).
  const ids = (sp.get('ids') ?? '').split(',').filter(s => /^\d+$/.test(s)).slice(0, 50).map(Number);
  const q: TaskerTasksQuery & { ids?: number[] } = ids.length ? { ids } : {
    view,
    from: ymdParam(sp.get('from')) ?? undefined,
    to: ymdParam(sp.get('to')) ?? undefined,
    managerId: intParam(sp.get('managerId')) ?? undefined,
    ropId: intParam(sp.get('ropId')) ?? undefined,
    metricId: sp.get('metricId') || undefined,
    mine: mine === 'created' || mine === 'watch' ? mine : undefined,
    doneDays: view === 'board' ? parseDoneDays(sp.get('done')) : undefined,
  };
  try {
    const tasks = await listTasks(auth.session, auth.scope, q);
    const sessions = await listSessions(auth.session, auth.scope, {
      ropId: q.ropId ?? null, metricId: q.metricId ?? null, from: q.from ?? null, to: q.to ?? null,
      // Доска без окна — сессии её задач; неделя/сегодня — сессии в окне.
      ...(q.from || q.to ? {} : { ids: [...new Set(tasks.map(t => t.sessionId).filter((x): x is number => x !== null))] }),
    });
    // Записи на обучения (сессия D, миграция 275) — для «Недели»/«Сегодня»; сбой обучений не ломает доску.
    // Фильтр РОПа (собрание 30.11 п.7: у Новикова в расписании были Колганова и Лунёва из команды Руденко) — только
    // записи менеджеров его команды; в слоте занятия видны только они.
    const ropTeam = q.ropId && !q.managerId && (q.from || q.to) ? await teamOfRop(q.ropId, tasks.map(t => t.manager.id)) : null;
    const trainings = ropTeam && ropTeam.length === 0 ? [] : await getTrainingActor(auth.session)
      .then(actor => listEnrollments(actor, { managerIds: q.managerId ? [q.managerId] : ropTeam ?? [], from: q.from ?? null, to: q.to ?? null }))
      .catch(e => { console.warn('[tasker] обучения:', e instanceof Error ? e.message : e); return []; });
    // Вхождения регулярных собраний — только для «Недели»/«Сегодня» (окно задано); сбой не ломает виды.
    const meetings = q.from && q.to
      ? await listMeetings(auth.session, auth.scope, { from: q.from, to: q.to, managerId: q.managerId ?? null, ropId: q.ropId ?? null })
        .then(r => r.occurrences)
        .catch(e => { if ((e as { code?: string }).code !== '42P01') console.warn('[tasker] собрания:', e instanceof Error ? e.message : e); return []; })
      : [];
    // Общий канбан (ТЗ 08.12, этап 2): «новое», заметки, сделки «сейчас» — сбой не ломает список.
    await withBoardExtras(tasks, String(auth.session.id), auth.session.bitrixUserId ? String(auth.session.bitrixUserId) : null);
    // Поиск (встреча 17.12): ?q= — на сервере, по видимому и скрытому (товары, адрес, телефоны клиента — в ответ не уходят).
    const text = ids.length ? '' : (sp.get('q') ?? '').trim().slice(0, 200);
    // Отсечка «Очистить «Выполнено»» — чтобы колонка сказала, что закрытое до неё скрыто, и предложила «за 7/30/90 дней».
    const doneClearedAt = !ids.length && view === 'board' && !q.from && !q.to ? (await loadSettings()).boardDoneClearedAt : null;
    const body: TaskerTasksResponse = { tasks: text ? await filterTasksByQuery(tasks, text) : tasks, sessions, trainings, meetings, doneClearedAt };
    return NextResponse.json(body);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  const denied = permError(auth.session, 'action.tasker.assign');
  if (denied) return denied;
  try {
    const raw = await req.json().catch(() => null);
    const { _activity, ...body } = (raw && typeof raw === 'object' ? raw : {}) as { _activity?: { path?: unknown } } & Record<string, unknown>;
    const out = await createTasks(auth.session, auth.scope, raw && typeof raw === 'object' ? body : raw);
    void logTaskerCreated(auth.session, out.created, 'metric', _activity?.path);
    return NextResponse.json(out);
  } catch (e) {
    return errorResponse(e);
  }
}
