// История стадий сделки (Осипов 24.11) — общая для окна задачи больших и повторки. Битрикс crm.stagehistory.list —
// только чтение; доступ проверяет вызывающий роут.
import { bx } from '@/lib/bitrix/notify';
import { dealStageNames } from './enrich';
import { crmReadWebhook } from './rest';
import type { BigStageStep } from './types';

interface Row { TYPE_ID: number | string; CREATED_TIME: string; STAGE_ID: string; STAGE_SEMANTIC_ID?: string }

export async function dealStageSteps(dealId: number): Promise<BigStageStep[]> {
  const [r, names] = await Promise.all([
    bx(crmReadWebhook(), 'crm.stagehistory.list', {
      entityTypeId: 2, order: { CREATED_TIME: 'ASC' }, filter: { OWNER_ID: dealId },
      select: ['TYPE_ID', 'CREATED_TIME', 'STAGE_ID', 'STAGE_SEMANTIC_ID'],
    }) as Promise<{ result?: { items?: Row[] } }>,
    dealStageNames().catch(() => new Map<string, { name: string; color: string | null }>()),
  ]);
  return (r.result?.items ?? []).map(x => {
    const t = Number(x.TYPE_ID);
    return {
      at: new Date(x.CREATED_TIME).toISOString(), stageId: x.STAGE_ID,
      name: names.get(x.STAGE_ID)?.name ?? x.STAGE_ID, color: names.get(x.STAGE_ID)?.color ?? null,
      kind: t === 1 ? 'created' : t === 5 ? 'funnel' : 'moved',
      semantic: x.STAGE_SEMANTIC_ID === 'S' ? 'won' : x.STAGE_SEMANTIC_ID === 'F' ? 'lost' : null,
    };
  });
}
