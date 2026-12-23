// Сохранённый отчёт открывается с той группировкой, с которой сохранён (#14208).
// Было: в окно сохранения уходила viewGrouping — «По типу/виду/проекту» превращались в «По отделу».
// Страницу без DOM не отрендерить, поэтому проверяется сама цепочка «состояние → окно → API → пресет».
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = read('features/reports/ui/SalesReportPage.tsx');

const modal = page.match(/<SaveReportModal\b[\s\S]*?\n\s*\/>/)?.[0];
assert.ok(modal, 'не найден вызов SaveReportModal');
assert.match(modal, /\sgrouping=\{grouping\}/, 'в сохранение должна уходить выбранная группировка');
assert.doesNotMatch(modal, /viewGrouping\}/);

assert.match(read('features/reports/ui/SaveReportModal.tsx'), /\n\s*grouping,\n/, 'окно передаёт grouping без подмены');
for (const route of ['app/api/saved-reports/route.ts', 'app/api/saved-reports/[id]/route.ts']) {
  assert.match(read(route), /body\.grouping/, `${route}: grouping пишется как пришёл`);
}
// Открытие: значение из отчёта ставится как есть, и URL-состояние его принимает.
assert.match(page, /setGrouping\(p\.grouping\)/);
const accepted = page.match(/useUrlState<Grouping>\('grouping', enumParam\(\[([^\]]+)\]/)?.[1] ?? '';
for (const value of ['none', 'team', 'branch', 'total', 'src_project', 'src_channel', 'src_kind']) {
  assert.ok(accepted.includes(`'${value}'`), `URL-состояние не принимает ${value}`);
}

console.log('saved grouping: ok');
