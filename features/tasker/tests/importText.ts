// Импорт пачки вопросов теста из текста (просьба тренера 01.12: «я сделаю тесты по разным материалам, а потом их
// просто загрузим»). Чистая функция — без React, проверяется скриптом. Два формата, определяются сами:
//
// 1) Текст — вопросы разделены пустой строкой (или начинаются с «1.», «2)»), варианты — строки с маркером:
//      1. Какой уклон минимален для металлочерепицы?
//      - 5°
//      + 14°
//      - 30°
//    «+» или «*» — правильный, «-» / «–» / «a)» / «1)» — неправильный. Строка «? пояснение» — пояснение для тренера.
//    Несколько правильных → вопрос «несколько ответов».
// 2) Таблица (вставка из Excel / Google Таблиц — колонки через Tab): вопрос | вариант | вариант | …;
//    правильные варианты помечены «*» или «+» в начале ячейки. Необязательная первая строка-заголовок
//    («Вопрос …») пропускается.
import type { TestQuestion } from './types';

export interface ImportResult { questions: TestQuestion[]; errors: string[] }

const MAX_QUESTIONS = 100; // как normalizeQuestions на сервере
const MAX_OPTIONS = 10;
const newId = () => Math.random().toString(36).slice(2, 10);

const CORRECT_RE = /^\s*[+*✓✔]\s*/;
const WRONG_RE = /^\s*(?:[-–—•]|[a-zа-яё]\)|\d{1,2}\))\s+/i;
const QNUM_RE = /^\s*(?:вопрос\s*)?\d{1,3}\s*[.)]\s+/i;

function build(text: string, opts: { text: string; correct: boolean }[], explanation: string, n: number, errors: string[]): TestQuestion | null {
  const q = text.trim();
  const options = opts.map(o => ({ ...o, text: o.text.trim() })).filter(o => o.text);
  if (!q && !options.length) return null;
  if (!q) { errors.push(`Вопрос ${n}: нет текста вопроса`); return null; }
  if (options.length < 2) { errors.push(`Вопрос ${n} «${q.slice(0, 40)}»: меньше двух вариантов`); return null; }
  if (options.length > MAX_OPTIONS) { errors.push(`Вопрос ${n} «${q.slice(0, 40)}»: больше ${MAX_OPTIONS} вариантов`); return null; }
  const correct = options.filter(o => o.correct).length;
  if (!correct) { errors.push(`Вопрос ${n} «${q.slice(0, 40)}»: не отмечен правильный вариант (+ или * в начале)`); return null; }
  return {
    id: newId(), kind: correct > 1 ? 'multi' : 'single', text: q.slice(0, 2000), imageUrl: null,
    explanation: explanation.trim().slice(0, 2000),
    options: options.map(o => ({ id: newId(), text: o.text.slice(0, 500), correct: o.correct })),
  };
}

function parseTable(lines: string[]): ImportResult {
  const errors: string[] = [];
  const questions: TestQuestion[] = [];
  let n = 0;
  for (const [i, line] of lines.entries()) {
    const cells = line.split('\t').map(c => c.trim());
    if (cells.every(c => !c)) continue;
    if (i === 0 && /^вопрос/i.test(cells[0]) && !cells.slice(1).some(c => CORRECT_RE.test(c))) continue; // заголовок
    n++;
    const opts = cells.slice(1).filter(Boolean).map(c => ({ correct: CORRECT_RE.test(c), text: c.replace(CORRECT_RE, '') }));
    const q = build(cells[0], opts, '', n, errors);
    if (q) questions.push(q);
  }
  return { questions, errors };
}

function parseText(lines: string[]): ImportResult {
  const errors: string[] = [];
  const questions: TestQuestion[] = [];
  let n = 0;
  let qText = '';
  let opts: { text: string; correct: boolean }[] = [];
  let expl = '';
  const flush = () => {
    if (!qText.trim() && !opts.length) return;
    n++;
    const q = build(qText, opts, expl, n, errors);
    if (q) questions.push(q);
    qText = ''; opts = []; expl = '';
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { if (opts.length) flush(); continue; }
    if (CORRECT_RE.test(line)) { opts.push({ correct: true, text: line.replace(CORRECT_RE, '') }); continue; }
    if (WRONG_RE.test(line) && qText) { opts.push({ correct: false, text: line.replace(WRONG_RE, '') }); continue; }
    if (/^\s*\?\s*/.test(line) && qText) { expl += (expl ? '\n' : '') + line.replace(/^\s*\?\s*/, ''); continue; }
    // Обычная строка: новый вопрос, если варианты уже были или строка начинается с номера.
    if (opts.length || (QNUM_RE.test(line) && qText)) flush();
    qText += (qText ? '\n' : '') + line.replace(QNUM_RE, '');
  }
  flush();
  return { questions, errors };
}

export function parseQuestionsText(input: string): ImportResult {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const tabbed = lines.filter(l => l.includes('\t')).length;
  const nonEmpty = lines.filter(l => l.trim()).length;
  const res = tabbed > 0 && tabbed >= nonEmpty / 2 ? parseTable(lines) : parseText(lines);
  if (res.questions.length > MAX_QUESTIONS) {
    res.errors.push(`Больше ${MAX_QUESTIONS} вопросов — взяты первые ${MAX_QUESTIONS}`);
    res.questions = res.questions.slice(0, MAX_QUESTIONS);
  }
  return res;
}
