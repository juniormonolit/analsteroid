// «Поставщики и закупки» по задаче-запросу: права → задача (та же видимость, что у карточки) → позиции из таблицы
// описания (description.ts productRows) + товары сделки (sa.deals.products) → repo.buildSuppliers.
import { analyticsDb, systemDb } from '@/lib/db/clients';
import { parseTaskDescription, productRows } from '../tasks/description';
import { loadVisibleTask, TaskReadError } from '../tasks/details';
import { taskUrl } from '../tasks/load';
import type { Viewer } from '../tasks/board';
import type { LogistSuppliersResponse } from './contract';
import { buildSuppliers, mergePositions, type PositionInput } from './repo';
import { loadSupplierSettings } from './settings';

/** Поставщики и закупочные цены — только логисту и руководителю снабжения (владелец 10.12). Менеджеру — 403. */
export function canSeeSuppliers(v: Viewer): boolean {
  return v.viewer.isLogist || v.viewer.isLogistLead;
}

/** Товары сделки из sa.deals.products (услуги — тоже: перевозчики логисту нужны). Нет sa — пусто. */
async function dealPositions(dealId: number): Promise<PositionInput[]> {
  try {
    const r = await analyticsDb().query<{ products: { name?: string; type?: string; quantity?: number | string; measure?: string }[] | null }>(
      'SELECT products FROM sa.deals WHERE deal_id = $1', [dealId]);
    return (r.rows[0]?.products ?? [])
      .filter(p => p?.name && String(p.name).trim())
      .map(p => ({
        name: String(p.name).trim(), source: 'deal' as const, kind: p.type === 'услуга' ? 'service' as const : 'product' as const,
        qtyText: p.quantity != null ? `${p.quantity}${p.measure ? ` ${p.measure}` : ''}` : null,
      }));
  } catch (e) {
    console.warn(`[logist-suppliers] товары сделки ${dealId} недоступны:`, e instanceof Error ? e.message : e);
    return [];
  }
}

export async function buildTaskSuppliers(taskId: number, v: Viewer): Promise<LogistSuppliersResponse> {
  if (!canSeeSuppliers(v)) throw new TaskReadError('Поставщики и закупки видны только логистам', 403, 'forbidden');
  const { raw, core } = await loadVisibleTask(taskId, v, ['DESCRIPTION']);
  // Колонки «Свои / Дебиторка / Курьеры / Коррекция» (17.12) — не запросы на товар: блок только у запросов.
  if (core.section !== 'request') throw new TaskReadError('Поставщики и закупки — только у запросов на товар', 403, 'forbidden');
  const fromTask: PositionInput[] = productRows(parseTaskDescription(String(raw.description ?? '')))
    .map(p => ({ name: p.name, source: 'task', kind: p.kind, qtyText: p.qtyText || null }));
  // Заголовок свободным текстом («штуцер хуюцер 10 шт») — тоже позиция, если таблицы нет.
  if (!fromTask.length && core.title.free && core.title.raw.trim()) {
    fromTask.push({ name: core.title.raw.trim().slice(0, 200), source: 'task', kind: 'product', qtyText: null });
  }
  const fromDeal = core.deal ? await dealPositions(core.deal.id) : [];
  const { tripCost } = await loadSupplierSettings(systemDb());
  return buildSuppliers(systemDb(), mergePositions(fromTask, fromDeal), {
    region: core.project.region, tripCost,
    taskUrl: id => taskUrl(0, id),
  });
}
