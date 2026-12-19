// Фильтр «Отделы» с выбором отдельных менеджеров (задача 19.12, владелец: «хотелось бы ещё
// отдел раскидать по менеджерам, чтоб мог по ним повыбирать»).
//
// Формат не меняется: тот же массив departmentIds (bitrix_department_id отделов), в который
// поштучно выбранные менеджеры попадают токенами `m_<bitrix_user_id>`. Отдел целиком — по-прежнему
// его id; токены — только у отделов, выбранных частично. Старые ссылки, сохранённые настройки
// аккаунта и кэш-ключи (только отделы) работают как раньше. Модуль без зависимостей от БД —
// годится и клиенту (пикер), и серверу (движки отчётов).

export const MANAGER_TOKEN_PREFIX = 'm_';

export const managerToken = (bitrixUserId: string | number): string => `${MANAGER_TOKEN_PREFIX}${bitrixUserId}`;

export function isManagerToken(s: string): boolean {
  return /^m_\d+$/.test(s);
}

/** Разложить выбор на отделы и поштучно выбранных менеджеров (bitrix user id). */
export function splitDeptSelection(ids: readonly string[]): { deptIds: string[]; managerIds: string[] } {
  const deptIds: string[] = [];
  const managerIds: string[] = [];
  for (const id of ids) {
    if (isManagerToken(id)) managerIds.push(id.slice(MANAGER_TOKEN_PREFIX.length));
    else deptIds.push(id);
  }
  return { deptIds, managerIds };
}

/**
 * SQL-условие «строка sa.org_resolved_hierarchy входит в выбор»: её отдел в списке ИЛИ менеджер
 * выбран поштучно. `param` — плейсхолдер массива выбора ('$1', '$3::text[]'), тот же, что раньше
 * стоял в `bitrix_department_id::text = ANY(...)`. Остальные условия места (is_active и т.п.)
 * не трогаются — уволенные отсекаются так же, как при выборе отдела целиком.
 */
export function orhInSelectionSql(alias: string | null, param: string): string {
  const a = alias ? `${alias}.` : '';
  return `(${a}department_id IN (SELECT id FROM sa.departments WHERE bitrix_department_id::text = ANY(${param}))`
    + ` OR ('${MANAGER_TOKEN_PREFIX}' || ${a}manager_bitrix_user_id::text) = ANY(${param}))`;
}

/** Подпись кнопки фильтра: «Все отделы» / «3 отд.» / «2 отд. · 5 мен.» / «5 мен.». */
export function deptSelectionLabel(ids: readonly string[]): string {
  if (ids.length === 0) return 'Все отделы';
  const { deptIds, managerIds } = splitDeptSelection(ids);
  const parts: string[] = [];
  if (deptIds.length) parts.push(`${deptIds.length} отд.`);
  if (managerIds.length) parts.push(`${managerIds.length} мен.`);
  return parts.join(' · ');
}

// ── Дерево пикера: отделы → подотделы → менеджеры ─────────────────────────────
// Внутри пикера выбор держится в «развёрнутом» виде: отдел целиком = его id + id всех
// подотделов + токены всех его менеджеров. Наружу уходит «сжатый»: токены менеджеров,
// чей отдел выбран целиком, выкидываются (сервер и так берёт всех активных менеджеров
// отдела). Отдел выбран ⇔ выбраны ВСЕ его подотделы и ВСЕ его менеджеры (правило 13.11).

export interface DeptSelectionNode {
  bitrixId: string;
  children?: DeptSelectionNode[];
  managers?: { id: string }[];
}

const tokensOf = (n: DeptSelectionNode): string[] => (n.managers ?? []).map(m => managerToken(m.id));

/** Все id узла: сам отдел, его менеджеры, всё поддерево. */
export function allSelectionIds(n: DeptSelectionNode): string[] {
  return [n.bitrixId, ...tokensOf(n), ...(n.children ?? []).flatMap(allSelectionIds)];
}

/** Родитель в выборе ⇔ выбраны все потомки (подотделы и менеджеры). Обход снизу вверх. */
export function normalizeSelection(tree: DeptSelectionNode[], selected: Set<string>): Set<string> {
  const next = new Set(selected);
  const walk = (n: DeptSelectionNode): boolean => {
    const kids = n.children ?? [];
    const tokens = tokensOf(n);
    if (!kids.length && !tokens.length) return next.has(n.bitrixId);
    const kidsFull = kids.map(walk).every(Boolean);
    const full = kidsFull && tokens.every(t => next.has(t));
    if (full) next.add(n.bitrixId); else next.delete(n.bitrixId);
    return full;
  };
  tree.forEach(walk);
  return next;
}

/** Сохранённый выбор → развёрнутый вид пикера (отдел целиком раскрывается до менеджеров). */
export function expandSelection(tree: DeptSelectionNode[], ids: readonly string[]): Set<string> {
  const next = new Set(ids);
  const walk = (n: DeptSelectionNode) => {
    if (next.has(n.bitrixId)) allSelectionIds(n).forEach(id => next.add(id));
    (n.children ?? []).forEach(walk);
  };
  tree.forEach(walk);
  return normalizeSelection(tree, next);
}

/** Развёрнутый вид → то, что уходит на сервер: без токенов менеджеров выбранных целиком отделов. */
export function compressSelection(tree: DeptSelectionNode[], selected: Set<string>): string[] {
  const norm = normalizeSelection(tree, selected);
  const covered = new Set<string>();
  const walk = (n: DeptSelectionNode) => {
    if (norm.has(n.bitrixId)) tokensOf(n).forEach(t => covered.add(t));
    (n.children ?? []).forEach(walk);
  };
  tree.forEach(walk);
  return [...norm].filter(id => !covered.has(id));
}
