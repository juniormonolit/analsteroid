// Подстановка плейсхолдеров в шаблон ответа логиста. Чистая функция (тесты — assert-templates.ts).
// Правила:
//  - `{key}` из PLACEHOLDERS с непустым значением → значение;
//  - известный ключ без данных → остаётся `{key}` как есть и попадает в missing (логист допишет руками);
//  - неизвестный `{что-то}` → остаётся как есть, в missing не попадает;
//  - deal_url без явного значения выводится из deal_id (ссылка на карточку сделки Битрикса).
import { PLACEHOLDERS, type PlaceholderKey, type RenderResult, type TemplateContext } from './types';

export const BITRIX_DEAL_URL_PREFIX = 'https://td.monolit-crm.ru/crm/deal/details/';

const KNOWN = new Set<string>(PLACEHOLDERS.map(p => p.key));

function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return String(v).trim();
}

/** Значения контекста с выведенным deal_url. */
export function contextValues(ctx: TemplateContext): Record<PlaceholderKey, string> {
  const dealId = str(ctx.deal_id);
  return {
    manager_name: str(ctx.manager_name),
    deal_id: dealId,
    deal_url: str(ctx.deal_url) || (/^\d+$/.test(dealId) ? `${BITRIX_DEAL_URL_PREFIX}${dealId}/` : ''),
    product_group: str(ctx.product_group),
    volume: str(ctx.volume),
    address: str(ctx.address),
    logist_name: str(ctx.logist_name),
  };
}

export function renderTemplate(body: string, ctx: TemplateContext): RenderResult {
  const values = contextValues(ctx);
  const missing: PlaceholderKey[] = [];
  const text = body.replace(/\{([a-z_]+)\}/g, (whole, key: string) => {
    if (!KNOWN.has(key)) return whole;
    const k = key as PlaceholderKey;
    const v = values[k];
    if (v) return v;
    if (!missing.includes(k)) missing.push(k);
    return whole;
  });
  return { text, missing };
}

/** Какие известные плейсхолдеры встречаются в тексте (подсказка в редакторе). */
export function usedPlaceholders(body: string): PlaceholderKey[] {
  const out: PlaceholderKey[] = [];
  for (const m of body.matchAll(/\{([a-z_]+)\}/g)) {
    if (KNOWN.has(m[1]) && !out.includes(m[1] as PlaceholderKey)) out.push(m[1] as PlaceholderKey);
  }
  return out;
}
