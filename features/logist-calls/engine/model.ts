// Типы и чистая логика «Звонки логистов → кого чинить» (без БД — импортируется и клиентом). Загрузчик — health.ts.

/** Окна «сейчас» в днях. */
export const WINDOW_SHORT = 7;
export const WINDOW = 14;
/** Источник без новых строк дольше — «стоит». */
export const STALE_HOURS = 48;

export interface SourceAgg {
  lastAt: string | null;
  n7: number; n14: number;
  /** Состоялся разговор (va.calls: result=completed; calls_logist: failed_code=200). */
  talk14: number;
  /** Есть запись разговора. */
  rec14: number;
  /** Есть расшифровка. */
  tr14: number;
  /** va.calls: из них с меткой not_owner (звонил не ответственный по сделке). */
  notOwner14?: number;
  /** Всего звонков с начала текущего закрепления учётки. */
  total: number;
}

export type HealthStatus = 'never' | 'no_calls' | 'no_talk' | 'no_records' | 'no_transcripts' | 'partial' | 'ok';

export interface LogistHealthRow {
  logistId: string;
  code: string | null;
  name: string;
  bitrixId: string;
  since: string;
  deals: SourceAgg;
  all: SourceAgg;
  status: HealthStatus;
  label: string;
}

export interface SourceInfo { lastAt: string | null; staleSince: string | null }

export interface LogistCallsHealth {
  generatedAt: string;
  sources: { all: SourceInfo; deals: SourceInfo };
  rows: LogistHealthRow[];
}

export const STATUS_ORDER: HealthStatus[] = ['never', 'no_calls', 'no_talk', 'no_records', 'no_transcripts', 'partial', 'ok'];


const fmtD = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' });

/** Итоговая метка строки. Стоящий источник не даёт звонков — считаем только живые. Чистая функция (тест). */
export function healthStatus(deals: SourceAgg, all: SourceAgg, allAlive: boolean): { status: HealthStatus; label: string } {
  const srcs = allAlive ? [deals, all] : [deals];
  const sum = (k: 'n14' | 'talk14' | 'rec14' | 'tr14') => srcs.reduce((a, s) => a + s[k], 0);
  // Звонок из обоих источников может быть одним и тем же (сделка) — для метки важны нули, не точные суммы.
  const n14 = sum('n14'), talk = sum('talk14'), rec = sum('rec14'), tr = sum('tr14');
  if (n14 === 0) {
    if (deals.total === 0 && all.total === 0) return { status: 'never', label: 'Ни одного звонка в базе' };
    const last = [deals.lastAt, all.lastAt].filter((x): x is string => !!x).sort().pop();
    return { status: 'no_calls', label: `Нет звонков ${WINDOW} дн.${last ? ` (последний ${fmtD(last)})` : ''}` };
  }
  if (talk === 0) return { status: 'no_talk', label: 'Только недозвоны — ни одного разговора' };
  if (rec === 0) return { status: 'no_records', label: 'Звонки без записей' };
  if (tr === 0) return { status: 'no_transcripts', label: 'Записи без расшифровок' };
  if (tr < rec * 0.5) return { status: 'partial', label: `Расшифрована часть записей (${tr} из ${rec})` };
  return { status: 'ok', label: 'Ок' };
}
