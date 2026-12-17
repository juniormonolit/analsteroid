// Проверка: файлы из окон канбанов уходят в чат задачи файлом, а не словом «Файлы» (17.12, Коваленко).
// Мок Битрикса — подмена fetch: записываем, какие методы и с чем уходят. В боевой Битрикс ничего не пишется.
// npm run test:task-chat-files
import assert from 'node:assert/strict';

process.env.BITRIX_WEBHOOK_URL = 'https://bx.mock/rest/1/test';
type Call = { method: string; params: Record<string, unknown> };
let calls: Call[] = [];
let chatId: number | null = 555;
let fileCommitOk = true;
let commentOk = true;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).replace(/^.*\/(.+?)\.json$/, '$1');
  const params = JSON.parse(String(init?.body ?? '{}'));
  calls.push({ method, params });
  const json = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (method === 'tasks.task.get') return json({ task: { id: String(params.taskId), chatId } });
  if (method === 'im.disk.file.commit') return fileCommitOk ? json({ FILES: {} }) : new Response(JSON.stringify({ error: 'ACCESS_DENIED' }), { status: 400 });
  if (method === 'task.commentitem.add') return commentOk ? json(777) : new Response(JSON.stringify({ error: 'ERROR' }), { status: 400 });
  return json(true);
}) as typeof fetch;

const { postTaskMessage, filesCaption, CHAT_FILES_LINK_WARNING } = await import('../features/repeat-kanban/engine/taskChatMessage');
const { commentTask } = await import('../features/repeat-kanban/engine/taskReview');
const { postToTaskChat } = await import('../features/repeat-kanban/engine/createDeal');
const reset = () => { calls = []; chatId = 555; fileCommitOk = true; commentOk = true; };
const methods = () => calls.map(c => c.method);
const FILE = [{ id: 901, name: 'смета.pdf' }];

// 1. Только файл, задача с чатом: файл — im.disk.file.commit в чат, никакого commentitem «Файлы».
reset();
let r = await postTaskMessage({ taskId: 10, authorId: '1923', authorLabel: 'Леонид Коваленко', text: '', files: FILE });
assert.deepEqual(methods(), ['tasks.task.get', 'im.disk.file.commit'], 'только файл: чат задачи + commit');
const commit = calls[1].params;
assert.equal(commit.CHAT_ID, 555);
assert.deepEqual(commit.DISK_ID, [901]);
assert.equal(commit.MESSAGE, 'Файл «смета.pdf» от [USER=1923]Леонид Коваленко[/USER] (из Монолитики)');
assert.equal(r.text, 'skipped'); assert.equal(r.files, 'chat'); assert.deepEqual(r.warnings, []);

// 2. Текст + файлы: текст от автора (без вложения), файлы — в чат.
reset();
r = await postTaskMessage({ taskId: 10, authorId: '1923', authorLabel: 'Л', text: 'Посмотри', files: [...FILE, { id: 902, name: 'фото.jpg' }] });
assert.deepEqual(methods(), ['tasks.task.get', 'task.commentitem.add', 'im.disk.file.commit']);
const c1 = calls[1].params as { FIELDS: Record<string, unknown> };
assert.equal(c1.FIELDS.POST_MESSAGE, 'Посмотри'); assert.equal(c1.FIELDS.AUTHOR_ID, 1923);
assert.equal(c1.FIELDS.UF_FORUM_MESSAGE_DOC, undefined, 'вложение в commentitem не кладём — Битрикс его теряет');
assert.match(String(calls[2].params.MESSAGE), /^Файлы «смета\.pdf», «фото\.jpg» от /);
assert.equal(r.text, 'posted'); assert.equal(r.files, 'chat');

// 3. Чат не принял файл — ссылка через Монолитику от автора + предупреждение.
reset(); fileCommitOk = false;
r = await postTaskMessage({ taskId: 10, authorId: '1923', authorLabel: 'Л', text: '', files: FILE });
assert.deepEqual(methods(), ['tasks.task.get', 'im.disk.file.commit', 'task.commentitem.add']);
const link = String((calls[2].params as { FIELDS: { POST_MESSAGE: string } }).FIELDS.POST_MESSAGE);
assert.match(link, /^Файл \(открыть через Монолитику\):\n\[URL=.+\/api\/big-deals-kanban\/upload\/901\?s=[0-9a-f]{24}\]смета\.pdf\[\/URL\]$/);
assert.equal(r.files, 'link'); assert.deepEqual(r.warnings, [CHAT_FILES_LINK_WARNING]);

// 4. Задача старого вида без чата: файл вложением комментария, без текста — подпись с именем, не «Файлы».
reset(); chatId = null;
r = await postTaskMessage({ taskId: 10, authorId: '1923', authorLabel: 'Л', text: '', files: FILE });
assert.deepEqual(methods(), ['tasks.task.get', 'task.commentitem.add']);
const c4 = calls[1].params as { FIELDS: Record<string, unknown> };
assert.equal(c4.FIELDS.POST_MESSAGE, filesCaption(FILE, '1923', 'Л'));
assert.deepEqual(c4.FIELDS.UF_FORUM_MESSAGE_DOC, ['n901']);
assert.equal(r.files, 'comment');

// 5. Только текст — как раньше, без запроса чата.
reset();
r = await postTaskMessage({ taskId: 10, authorId: '1923', authorLabel: 'Л', text: 'привет' });
assert.deepEqual(methods(), ['task.commentitem.add']); assert.equal(r.files, 'none');

// 6. Без привязки к Битриксу (БЧ): текст от вебхука с именем в тексте.
reset();
r = await postTaskMessage({ taskId: 10, authorId: null, authorLabel: 'Иван', text: 'x' });
const c6 = calls[0].params as { FIELDS: Record<string, unknown> };
assert.equal(c6.FIELDS.AUTHOR_ID, undefined); assert.equal(c6.FIELDS.POST_MESSAGE, '[b]Иван[/b] (из Монолитики):\nx'); assert.ok(r.viaWebhook);

// 7. Пробный прогон: только план, в Битрикс ни одного вызова.
reset();
const plan: string[] = [];
await postTaskMessage({ taskId: 10, authorId: '1', authorLabel: 'Л', text: 't', files: FILE, dry: true, record: c => plan.push(c.method) });
assert.deepEqual(methods(), []); assert.deepEqual(plan, ['task.commentitem.add']);

// 8. postToTaskChat с пустым текстом больше не шлёт «Файлы».
reset();
await assert.rejects(() => postToTaskChat(10, '1', '', [901]), /Пустое сообщение/);
assert.deepEqual(methods(), []);

// 9. Окно повторки (commentTask): файл без текста — один commit в чат, текстового сообщения нет; Битрикс не взял ни файл,
//    ни ссылку — ошибка, а не тихое «отправлено».
const cur = { responsibleId: '2', createdById: '3', auditors: [], accomplices: [] };
reset();
let w = await commentTask({ taskId: 20, authorId: '1923', authorName: 'Леонид Коваленко', text: '', files: FILE, current: cur, canManage: true });
assert.deepEqual(methods(), ['tasks.task.get', 'im.disk.file.commit']); assert.equal(w.posted, true);
reset(); fileCommitOk = false; commentOk = false;
await assert.rejects(() => commentTask({ taskId: 20, authorId: '1923', authorName: 'Л', text: '', files: FILE, current: cur, canManage: true }), /не принял файл/);
reset(); fileCommitOk = false;
w = await commentTask({ taskId: 20, authorId: '1923', authorName: 'Л', text: 'см.', files: FILE, current: cur, canManage: true });
assert.deepEqual(w.warnings, [CHAT_FILES_LINK_WARNING], 'ссылка ушла — предупреждение в окно');

console.log('OK: task chat files');
