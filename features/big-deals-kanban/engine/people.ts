// Все активные сотрудники — наблюдатели и @-упоминания в карточке задачи канбана больших чеков (собрание 30.11, ТЗ п.1–2).
//
// Почему не /api/repeat-kanban/people: тот список — оргструктура продаж (sa.org_resolved_hierarchy: менеджеры, РОПы,
// главы отделов), её наполняет ночной org-sync из кастомного mlt.managers.list. Сверено 30.11 по Битриксу: Руденко
// (1990, РОП «Команды Руденко») в mlt.managers.list НЕТ — в оргструктуру он попадает только добором «глав отделов»,
// и только после очередного синка; Коваленко (1923, директор по продажам ОС) — глава «Департамента ОС», в выгрузке есть,
// но если синк на проде не прошёл (таблица не обновлялась), нет и его. Осипову нужны «все активные сотрудники», а не
// оргструктура продаж. Повторка свой список не меняет (там он — ещё и «И сменить менеджера на…»).
//
// Источник — живой Битрикс: user.get ACTIVE=Y, USER_TYPE=employee (на 30.11 — 433 человека, 9 страниц в одном batch),
// подпись — должность (WORK_POSITION) или отдел оргструктуры. Битрикс не ответил — оргструктура (getActiveEmployeeRoster),
// чтобы список не опустел. Кэш 10 мин.
import { cached } from '@/lib/cache/redis';
import { bx } from '@/lib/bitrix/notify';
import { getActiveEmployeeRoster } from '@/lib/org/employeeDirectory';
import { bxBatch, taskWebhook, type BatchCmd } from './rest';

export interface BigPersonOption { id: string; name: string; hint: string | null }

interface BxUser { ID: string | number; NAME?: string; LAST_NAME?: string; WORK_POSITION?: string; ACTIVE?: boolean | string }

const FILTER = { ACTIVE: true, USER_TYPE: 'employee' };
const SELECT = ['ID', 'NAME', 'LAST_NAME', 'WORK_POSITION', 'ACTIVE'];

async function fromBitrix(): Promise<BxUser[]> {
  const w = taskWebhook();
  const first = await bx(w, 'user.get', { FILTER, SELECT, start: 0 }) as { result?: BxUser[]; total?: number };
  const out = [...(first.result ?? [])];
  const total = Number(first.total) || out.length;
  const cmds: Record<string, BatchCmd> = {};
  for (let start = 50; start < total && start < 5000; start += 50) cmds[`p${start}`] = { method: 'user.get', params: { FILTER, SELECT, start } };
  if (Object.keys(cmds).length) {
    const b = await bxBatch<BxUser[]>(w, cmds);
    for (const k of Object.keys(cmds)) out.push(...(b.result[k] ?? []));
  }
  return out;
}

export async function activeEmployees(): Promise<BigPersonOption[]> {
  return cached<BigPersonOption[]>('big-deals:people:v1', 600, async () => {
    const roster = await getActiveEmployeeRoster().catch(() => []);
    const deptOf = new Map(roster.map(e => [String(e.bitrixId), e.departmentName]));
    const orgName = new Map(roster.filter(e => e.name && !/^User \d+$/.test(e.name)).map(e => [String(e.bitrixId), e.name]));
    const byId = new Map<string, BigPersonOption>();
    try {
      for (const u of await fromBitrix()) {
        const id = String(u.ID);
        if (!/^\d+$/.test(id) || u.ACTIVE === false || u.ACTIVE === 'N') continue;
        // Слоты без фамилии («manager2922») — имя из оргструктуры, если там оно человеческое.
        const bxName = [u.NAME, u.LAST_NAME].map(s => String(s ?? '').trim()).filter(Boolean).join(' ');
        const name = !String(u.LAST_NAME ?? '').trim() && orgName.get(id) ? orgName.get(id)! : bxName;
        if (!name) continue;
        const pos = String(u.WORK_POSITION ?? '').trim();
        byId.set(id, { id, name, hint: [pos, deptOf.get(id)].filter(Boolean).join(' · ') || null });
      }
    } catch (e) {
      console.warn('[big-deals people] Битрикс user.get не ответил — оргструктура:', e instanceof Error ? e.message : e);
    }
    // Оргструктура — добором: кого Битрикс не отдал (или весь список, если Битрикс лёг).
    for (const e of roster) {
      const id = String(e.bitrixId);
      if (!byId.has(id) && e.name && !/^User \d+$/.test(e.name)) byId.set(id, { id, name: e.name, hint: e.departmentName });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  });
}
