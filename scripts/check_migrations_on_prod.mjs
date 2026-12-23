// Сверка «миграции репозитория → живая база прода» — гард deploy.sh (23.12.2026).
//
// Раньше гард сравнивал dev-базу с продом (check_schema_drift.mjs) в старом кластере, которого нет с 09.11.2026:
// падал на подключении, и выкатки шли с обходом. Dev-базы больше нет, поэтому эталон — сами миграции:
// каждая таблица и колонка, которую они создают (и позже не удаляют), обязана быть на проде и быть видна
// роли приложения (information_schema показывает только доступное — заодно ловится забытый GRANT).
//
// Прод читаем по тому же ssh, что и сама выкатка; сессия только на чтение, секреты остаются на сервере.
import { execFileSync } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';

const REMOTE = 'junior@51.250.89.98';
const KEY = `${homedir()}/.ssh/ssh-key-1777295854643`;

/** Убрать комментарии, строки и тела функций: внутри них CREATE/ALTER — не схема. */
const clean = s => s
  .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, m => (/\b(create table|add column)\b/i.test(m) && /^\$\w*\$\s*(declare|begin)/i.test(m) ? m.replace(/^\$\w*\$|\$\w*\$$/g, ' ') : ' '))
  .replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''");
const name = s => { const p = s.replace(/"/g, '').toLowerCase().split('.'); return p.length > 1 ? p.join('.') : `public.${p[0]}`; };
function splitTop(s) {
  const out = []; let d = 0, cur = '';
  for (const c of s) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && d === 0) { out.push(cur); cur = ''; } else cur += c; }
  return [...out, cur].map(x => x.trim()).filter(Boolean);
}
function body(s, at) { let d = 0; for (let i = at; i < s.length; i++) { if (s[i] === '(') d++; if (s[i] === ')' && --d === 0) return s.slice(at + 1, i); } return ''; }

/** Схема, которую обещают миграции: «схема.таблица.колонка» → файл. */
export function expected(files) {
  const cols = new Map();
  const dropTable = t => { for (const k of cols.keys()) if (k.startsWith(`${t}.`)) cols.delete(k); };
  for (const { file, sql } of files) {
    const s = clean(sql);
    const re = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w."]+)\s*\(|\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)\s+([^;]*)|\bdrop\s+table\s+(?:if\s+exists\s+)?([\w.",\s]+?)(?:cascade|restrict)?\s*;/gi;
    for (const m of s.matchAll(re)) {
      if (m[1]) {
        const t = name(m[1]);
        for (const part of splitTop(body(s, m.index + m[0].length - 1))) {
          const c = /^"?([a-z_]\w*)"?\s/i.exec(part)?.[1]?.toLowerCase();
          if (c && !['primary', 'unique', 'constraint', 'check', 'foreign', 'exclude', 'like'].includes(c)) cols.set(`${t}.${c}`, file);
        }
      } else if (m[2]) {
        const t = name(m[2]);
        for (const part of splitTop(m[3])) {
          let x;
          if ((x = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?"?(\w+)"?\s+/i.exec(part)) && !/^add\s+(constraint|primary|unique|check|foreign|exclude)\b/i.test(part)) cols.set(`${t}.${x[1].toLowerCase()}`, file);
          else if ((x = /^drop\s+(?:column\s+)?(?:if\s+exists\s+)?"?(\w+)"?/i.exec(part)) && !/^drop\s+constraint\b/i.test(part)) cols.delete(`${t}.${x[1].toLowerCase()}`);
          else if ((x = /^rename\s+(?:column\s+)?"?(\w+)"?\s+to\s+"?(\w+)"?/i.exec(part)) && x[1].toLowerCase() !== 'to') { cols.delete(`${t}.${x[1].toLowerCase()}`); cols.set(`${t}.${x[2].toLowerCase()}`, file); }
          else if ((x = /^rename\s+to\s+"?(\w+)"?/i.exec(part))) {
            const nt = `${t.split('.')[0]}.${x[1].toLowerCase()}`;
            for (const [k, f] of [...cols]) if (k.startsWith(`${t}.`)) { cols.delete(k); cols.set(`${nt}.${k.split('.')[2]}`, f); }
          }
        }
      } else if (m[4]) m[4].split(',').map(x => x.trim()).filter(Boolean).forEach(t => dropTable(name(t)));
    }
  }
  return cols;
}

function prodColumns() {
  const sql = "SELECT table_schema||'.'||table_name||'.'||column_name FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema')";
  const remote = `set -a; . ~/analsteroid/secrets.env; set +a; PGCONNECT_TIMEOUT=15 PGOPTIONS='-cdefault_transaction_read_only=on -cstatement_timeout=30000' PGPASSWORD="$SYS_PG_PASSWORD" psql -X -At -v ON_ERROR_STOP=1 "host=$SYS_PG_HOST port=$SYS_PG_PORT dbname=$YC_SYSTEM_DB user=$SYS_PG_USER sslmode=require"`;
  const out = execFileSync('ssh', ['-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=10', '-i', KEY, REMOTE, remote], { input: sql, encoding: 'utf8', maxBuffer: 32e6 });
  const set = new Set(out.split('\n').map(x => x.trim()).filter(Boolean));
  if (set.size < 1000) throw new Error(`прод отдал подозрительно мало колонок: ${set.size}`);
  return set;
}

if (process.argv[1]?.endsWith('check_migrations_on_prod.mjs')) {
  const dirs = ['migrations', 'migrations/sa_org'];
  const files = dirs.flatMap(d => readdirSync(d).filter(f => f.endsWith('.sql') && !/^seed_/.test(f)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map(f => ({ file: `${d}/${f}`, sql: readFileSync(`${d}/${f}`, 'utf8') })));
  const want = expected(files);
  const prod = prodColumns();
  const missing = [...want].filter(([c]) => !prod.has(c)).sort(([a], [b]) => a.localeCompare(b));
  console.log(`Миграции ↔ прод: ожидается колонок ${want.size}, на проде видно ${prod.size}, нет на проде ${missing.length}.`);
  for (const [c, f] of missing) console.log(`  ${c}  ← ${f}`);
  if (missing.length) { console.log('Накатите миграции на прод ДО деплоя (и GRANT роли приложения).'); process.exit(1); }
}
