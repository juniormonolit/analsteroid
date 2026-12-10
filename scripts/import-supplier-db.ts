/**
 * Ручная заливка копии Базы поставщиков в system (миграция 326) — блок «Поставщики и закупки» окна запроса логисту.
 * Полная перезаливка supdb_* одной транзакцией (engine/suppliers/importer.ts).
 *
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/import-supplier-db.ts <data3.json> <suppliers.db>
 *   node --experimental-strip-types --import ./scripts/ts-resolve-register.mjs scripts/import-supplier-db.ts --fetch
 *     (--fetch — скачать архив по ssh: SUPPLIER_DB_SSH_TARGET, SUPPLIER_DB_SSH_KEY; архив — не чаще 12 раз в сутки)
 *
 * БД — как у приложения (systemDb: SYS_PG_* / YC_*; .env.local подхватывается). Файлы архива — данные, не код.
 */
import nextEnv from '@next/env';

nextEnv.loadEnvConfig(process.cwd());
const { systemDb } = await import('../lib/db/clients.ts');
const { readArchive, writeImport } = await import('../features/logist-kanban/engine/suppliers/importer.ts');
const { fetchAndImport } = await import('../features/logist-kanban/engine/suppliers/archive.ts');

const args = process.argv.slice(2);
try {
  const pool = systemDb();
  const r = args[0] === '--fetch'
    ? await fetchAndImport(pool)
    : args.length === 2
      ? await writeImport(pool, await readArchive(args[0], args[1]))
      : (console.error('Использование: import-supplier-db.ts <data3.json> <suppliers.db> | --fetch'), process.exit(2));
  console.log(`OK: товаров ${r.products}, поставщиков ${r.suppliers}, закупок ${r.purchases}, котировок ${r.quotes}, ${r.ms} мс`);
  await pool.end();
} catch (e) {
  console.error('Импорт не удался:', e instanceof Error ? e.message : e);
  process.exit(1);
}
