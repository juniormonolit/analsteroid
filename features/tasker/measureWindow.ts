// Окно автозамера — чистая функция без БД: ей пользуется и автозамер (engine/measure.ts), и окно задачи
// (подпись «На замере, с 07.12 по 13.12: 15,2 %», собрание 14.12).
// От дня постановки (МСК) до дня перед контрольной датой, не короче 7 дней.

const addDays = (ymd: string, days: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export function measureWindow(createdAtIso: string, controlDate: string): { from: string; to: string } {
  const created = new Date(new Date(createdAtIso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
  const to = addDays(controlDate, -1);
  const minFrom = addDays(to, -6);
  return { from: created < minFrom ? created : minFrom, to };
}
