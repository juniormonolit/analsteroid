// «Поставить задачу» из ЛЮБОЙ строки отчёта (встреча владельца 21.12: «из товарной группы надо так же ставить задачу,
// как и на менеджера, на любом уровне дриллдауна. Короче, из любого уровня отчёта»).
//
// ЧИСТАЯ функция: по строке (и уровню выше, если строка — внутри дриллдауна) решает, КАКУЮ задачу ставить:
//   • в строке есть менеджер (сам менеджер, менеджер внутри товарной группы, товарная группа у менеджера, команда) →
//     обычная задача менеджеру (CreateTaskDrawer, «Практика» / «Теория»); тема — товарная группа строки, если она
//     есть и шкала КЦ (id группы = sa.product_groups.id), иначе колонка сортировки отчёта;
//   • менеджера нет: товарная группа → «Задача по товару» (РОПу / логисту / директору, тема — группа);
//     источник, период и прочее → «Задача РОПу» с цифрами строки в описании (без темы);
//   • ни то ни другое недоступно (нет прав) — null, кнопку не рисуем.
// Путь дриллдауна («Отчёт · Группа → Менеджер · 01.12 — 20.12») уходит в описание задачи.
// Тест — scripts/assert-report-row-task.ts.

export type RowTaskEntity = 'manager' | 'product-group' | 'other';

export interface RowTaskRow {
  kind: RowTaskEntity;
  id: string;
  name: string;
}

export interface RowTaskInput {
  /** Строка, у которой нажали. */
  row: RowTaskRow;
  /** Цель дриллдауна (строка основного отчёта), если нажали в мини-отчёте. */
  parent?: RowTaskRow | null;
  /** Менеджеры строки-команды (__team__…): задача — каждому, исполнитель — РОП команды. */
  teamManagerIds?: string[];
  /** Шкала товарных групп отчёта: только у 'kc' id строки = id товарной группы (тема pg_<id>_amount). */
  productGroupMode: string;
  /** Название отчёта (вкладки). */
  reportTitle: string;
  /** Период цифр строки, YYYY-MM-DD. */
  period: { from: string; to: string };
  /** Видимые цифры строки (колонка → значение), уже отформатированные. */
  figures: { label: string; value: string }[];
  /** Пометка среза («выбранные отделы») — в источник цифр. */
  scopeNote?: string | null;
}

export interface RowTaskCaps {
  /** action.tasker.assign (и не режим просмотра) — задача менеджеру. */
  manager: boolean;
  /** GET /api/tasker/rop-task → allowed — задача РОПу / по товару. */
  rop: boolean;
}

export type RowTaskPlan =
  | { kind: 'manager'; managerIds: string[]; productGroup: { id: string; name: string } | null; contextNote: string }
  | { kind: 'rop'; metricId: string; label: string; figures: { source: string; rows: { label: string; value: string }[] } | null }
  | null;

const isBitrixId = (v: string) => /^\d+$/.test(v);
const dm = (v: string) => `${v.slice(8, 10)}.${v.slice(5, 7)}`;

/** «Отчёт · Группа → Менеджер · 01.12 — 20.12» */
export function rowTaskPath(i: Pick<RowTaskInput, 'row' | 'parent' | 'reportTitle' | 'period' | 'scopeNote'>): string {
  const chain = [i.parent?.name, i.row.name].filter((x): x is string => !!x && !!x.trim()).join(' → ');
  return [i.reportTitle.trim(), chain, `${dm(i.period.from)} — ${dm(i.period.to)}`, i.scopeNote ?? '']
    .filter(Boolean).join(' · ');
}

export function planRowTask(i: RowTaskInput, caps: RowTaskCaps): RowTaskPlan {
  const { row, parent } = i;
  const managerIds = row.id.startsWith('__team__')
    ? [...new Set((i.teamManagerIds ?? []).filter(isBitrixId))]
    : row.kind === 'manager' && isBitrixId(row.id) ? [row.id]
    : parent?.kind === 'manager' && isBitrixId(parent.id) ? [parent.id]
    : [];
  const pgRow = row.kind === 'product-group' ? row : parent?.kind === 'product-group' ? parent : null;
  const productGroup = pgRow && i.productGroupMode === 'kc' && isBitrixId(pgRow.id) ? { id: pgRow.id, name: pgRow.name } : null;
  const path = rowTaskPath(i);

  if (managerIds.length && caps.manager) return { kind: 'manager', managerIds, productGroup, contextNote: path };
  if (!caps.rop) return null;
  // Синтетические строки без менеджеров (итог, филиал) и пустые команды — не ставим: непонятно, кому и про что.
  if (row.id.startsWith('__')) return null;
  const rows = i.figures.filter(f => f.label && f.value && f.value !== '—').slice(0, 12);
  return {
    kind: 'rop',
    metricId: productGroup ? `pg_${productGroup.id}_amount` : '',
    label: productGroup ? productGroup.name : row.name,
    figures: rows.length ? { source: path, rows } : null,
  };
}
