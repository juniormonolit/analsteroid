import { NextRequest, NextResponse } from 'next/server';
import { err, NO_STORE, parseId, withViewer } from '@/features/logist-kanban/engine/tasks/http';
import { answerFlags } from '@/features/logist-kanban/engine/answer/config';
import { canAnswer } from '@/features/logist-kanban/engine/answer/open';
import { AnswerServiceError, getCategories, getMargins, getProductions, getUnits, searchNomenclature } from '@/features/logist-kanban/engine/answer/service';

// Справочники формы «Ответить на запрос» — прокси к сервису ответов (у его методов нет авторизации, адрес в браузер
// не отдаём). GET ?kind=search&query=… | productions | units | margins; POST { items: [{ name, bitrixId }] } — категории.
// Только логисту / руководителю снабжения; задачу не читаем (справочники общие), id — для единого пути и прав.
export const dynamic = 'force-dynamic';

async function guarded(tag: string, fn: () => Promise<unknown>): Promise<Response> {
  return withViewer(tag, async v => {
    if (!canAnswer(v)) return err('Справочники ответа — только логистам', 403, 'forbidden');
    if (!answerFlags().apiUrl) return err('Не задан адрес сервиса ответов (LOGIST_ANSWER_API_URL)', 503, 'bitrix');
    try {
      return NextResponse.json(await fn(), { headers: { ...NO_STORE } });
    } catch (e) {
      if (e instanceof AnswerServiceError) return err(e.message, 502, 'bitrix');
      throw e;
    }
  });
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!parseId((await ctx.params).id)) return err('Некорректная задача', 400, 'invalid');
  const sp = req.nextUrl.searchParams;
  const kind = sp.get('kind');
  if (kind === 'search') return guarded('answer-search', async () => ({ items: await searchNomenclature(sp.get('query') ?? '') }));
  if (kind === 'productions') return guarded('answer-productions', async () => ({ items: await getProductions() }));
  if (kind === 'units') return guarded('answer-units', async () => ({ items: await getUnits() }));
  if (kind === 'margins') return guarded('answer-margins', async () => ({ margins: await getMargins() }));
  return err('Неизвестный справочник', 400, 'invalid');
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!parseId((await ctx.params).id)) return err('Некорректная задача', 400, 'invalid');
  const body = await req.json().catch(() => null) as { items?: { name?: unknown; bitrixId?: unknown }[] } | null;
  const items = (Array.isArray(body?.items) ? body!.items : []).slice(0, 100)
    .map(i => ({ name: String(i?.name ?? '').slice(0, 300), bitrixId: i?.bitrixId != null && String(i.bitrixId).trim() ? String(i.bitrixId) : null }))
    .filter(i => i.name);
  return guarded('answer-categories', async () => ({ items: await getCategories(items) }));
}
