// Ночная заливка Базы поставщиков на проде: скачать архив по ssh (учётка только на чтение) → достать data3.json и
// suppliers.db → importer.ts. Запускает фоновая задача supplierDb (instrumentation.ts), вручную —
// scripts/import-supplier-db.ts --fetch.
//
// Ограничения источника (договорённость с владельцем Базы): архив — не чаще 12 раз в сутки; несколько неудачных входов
// подряд — IP закрыт на 10 мин. Поэтому одна попытка за запуск, без перебора и повторов в цикле; ключ и учётка — из env:
//   SUPPLIER_DB_SSH_TARGET  — user@host (без него задача выключена);
//   SUPPLIER_DB_SSH_KEY     — путь к приватному ключу (без него задача выключена);
//   SUPPLIER_DB_KNOWN_HOSTS — необязательно: файл known_hosts с ключом сервера (иначе accept-new в ~/.ssh/known_hosts).
// Сервер на входе по ключу сам отдаёт tar (forced command): `ssh user@host > monolit.tar`.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { readArchive, writeImport, type ImportSummary } from './importer';

export function archiveConfig(): { target: string; key: string; knownHosts: string | null } | null {
  const target = process.env.SUPPLIER_DB_SSH_TARGET?.trim();
  const key = process.env.SUPPLIER_DB_SSH_KEY?.trim();
  if (!target || !key) return null;
  return { target, key, knownHosts: process.env.SUPPLIER_DB_KNOWN_HOSTS?.trim() || null };
}

function run(cmd: string, args: string[], opts: { stdoutTo?: string; timeoutMs: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', opts.stdoutTo ? 'pipe' : 'ignore', 'pipe'] });
    let err = '';
    p.stderr!.on('data', b => { if (err.length < 2000) err += String(b); });
    if (opts.stdoutTo) p.stdout!.pipe(createWriteStream(opts.stdoutTo));
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd}: не уложился в ${opts.timeoutMs / 1000} с`)); }, opts.timeoutMs);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new Error(`${cmd} завершился с кодом ${code}: ${err.trim().slice(0, 500)}`));
    });
  });
}

/** Скачать архив и достать два файла во временную папку. Возвращает пути и функцию уборки. */
export async function fetchArchive(): Promise<{ data3: string; sqlite: string; cleanup: () => Promise<void> }> {
  const cfg = archiveConfig();
  if (!cfg) throw new Error('не заданы SUPPLIER_DB_SSH_TARGET / SUPPLIER_DB_SSH_KEY');
  const dir = await mkdtemp(join(tmpdir(), 'supdb-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const tar = join(dir, 'monolit.tar');
    await run('ssh', [
      '-i', cfg.key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=20',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      ...(cfg.knownHosts ? ['-o', `UserKnownHostsFile=${cfg.knownHosts}`, '-o', 'StrictHostKeyChecking=yes'] : ['-o', 'StrictHostKeyChecking=accept-new']),
      cfg.target,
    ], { stdoutTo: tar, timeoutMs: 10 * 60_000 });
    const size = (await stat(tar)).size;
    if (size < 1_000_000) throw new Error(`архив подозрительно мал (${size} байт) — сервер не отдал данные`);
    // Только два известных файла из корня архива: остальное (код, доступы) не распаковываем.
    await run('tar', ['-xf', tar, '-C', dir, 'data3.json', 'suppliers.db'], { timeoutMs: 5 * 60_000 });
    await rm(tar, { force: true });
    return { data3: join(dir, 'data3.json'), sqlite: join(dir, 'suppliers.db'), cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

/** Скачать и перезалить. Временные файлы удаляются в любом случае. */
export async function fetchAndImport(pool: Pool): Promise<ImportSummary> {
  const a = await fetchArchive();
  try {
    return await writeImport(pool, await readArchive(a.data3, a.sqlite));
  } finally {
    await a.cleanup();
  }
}
