// Поиск в фильтре «Проект» (задача 14199): по названию бренда и проекта и по названиям, сайтам и
// телефонам источников внутри проекта. Только поиск: выбирается, как и прежде, проект или бренд.
// Клиентски-безопасный модуль: названий источников в нём нет, их передают аргументом.
import { sourceProject } from './sourceAttrs';
import { PROJECT_LIST } from './sourceFilter';

/** Источник из справочника приложения: новые, которых ещё нет в файле маркетинга. */
export type CatalogSource = { source_id: string; name?: string | null };

type Option = (typeof PROJECT_LIST)[number];
export interface FoundProject {
  project: Option;
  /** Названия совпавших источников; нет — проект найден по названию. */
  sources?: string[];
}

/** Регистр, «ё», «https://», «www», слеши, черта и лишние пробелы на поиск не влияют. */
export function normalizeSearch(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/https?:\/\//g, '').replace(/\bwww\./g, '')
    .replace(/[/\\|·]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Телефон, набранный как угодно («8 (495) 108-75-96»): цифры для сравнения; иначе пусто. */
function phoneVariants(query: string): string[] {
  const digits = query.replace(/\D/g, '');
  if (!/^[\d\s()+-]+$/.test(query.trim()) || digits.length < 5) return [];
  // 8 и +7 — один номер; в названии он может быть записан и без кода страны.
  return digits.length === 11 && /^[78]/.test(digits) ? [digits, `7${digits.slice(1)}`, digits.slice(1)] : [digits];
}

// Город и канал набирают по-русски и по-английски: слово подходит в любом из написаний.
const SPELLINGS = [
  ['спб', 'питер', 'санкт-петербург'], ['мск', 'москва'], ['крд', 'краснодар'], ['екб', 'екатеринбург'],
  ['seo', 'сео'], ['фид', 'feed'], ['авито', 'avito'], ['директ', 'direct'], ['google', 'гугл'], ['карты', 'maps'],
];
const spellings = (word: string) => SPELLINGS.find(group => group.includes(word)) ?? [word];

/** Слова запроса, каждое — со всеми написаниями. */
const words = (query: string) => normalizeSearch(query).split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).map(spellings);
const contains = (text: string, word: string[]) => word.some(w => text.includes(w));
const PHONE_RUN = /\d[\d ()-]*\d/g;

/** Разбор запроса: `text` — подходит ли строка; `source` — нашёлся ли источник внутри проекта. */
export function searchMatcher(query: string) {
  const list = words(query);
  const phones = phoneVariants(query);
  const has = (text: string) => list.every(w => contains(text, w));
  return {
    empty: list.length === 0,
    text: (s: string) => has(normalizeSearch(s)),
    // Слова можно брать из названия проекта («zhbi мск»), но хотя бы одно — из названия источника.
    source(name: string, projectLabel: string): boolean {
      if (phones.length) {
        return (name.match(PHONE_RUN) ?? []).some(run => phones.some(p => run.replace(/\D/g, '').includes(p)));
      }
      const own = normalizeSearch(name);
      return list.some(w => contains(own, w)) && has(`${own} ${normalizeSearch(projectLabel)}`);
    },
  };
}

/** Название источника для строки под проектом: без «https://», «www» и слеша после домена. */
export function sourceTitle(name: string): string {
  return name.replace(/https?:\/\//gi, '').replace(/\bwww\./gi, '').replace(/(\.[a-zа-я]{2,})\/(?=\s|$)/gi, '$1');
}

/** Куски строки с признаком совпадения — для подсветки. */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const low = text.toLowerCase().replace(/ё/g, 'е');
  const marked = new Array<boolean>(text.length).fill(false);
  const mark = (from: number, len: number) => marked.fill(true, from, from + len);
  const phones = phoneVariants(query);
  for (const p of phones) {
    for (const m of text.matchAll(new RegExp([...p].join('[ ()-]*'), 'g'))) mark(m.index, m[0].length);
  }
  if (!phones.length) {
    for (const w of words(query).flat()) {
      for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) mark(i, w.length);
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marked[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: marked[i] });
  }
  return parts;
}

/** Код источника → название из файла маркетинга (/api/catalog/source-names). */
export type SourceNames = Readonly<Record<string, string>>;

/** id проекта → названия его источников (по коду: сперва из файла, затем из справочника). */
function projectSources(catalog: readonly CatalogSource[], sourceNames: SourceNames): Map<string, string[][]> {
  const byCode = new Map<string, string[]>(Object.entries(sourceNames).map(([code, name]) => [code, [name]]));
  const catalogName = new Map<string, string>();
  for (const { source_id, name } of catalog) {
    if (!name) continue;
    catalogName.set(source_id, name);
    const names = byCode.get(source_id) ?? [];
    if (!names.includes(name)) byCode.set(source_id, [...names, name]);
  }
  const result = new Map<string, string[][]>();
  for (const [code, names] of byCode) {
    // Проект — тем же правилом, каким сервер отбирает сделки (attrIdSet).
    const project = sourceProject(code, catalogName.get(code));
    const list = result.get(project);
    if (list) list.push(names); else result.set(project, [names]);
  }
  return result;
}

/**
 * Сначала проекты, совпавшие названием, затем найденные только по источнику. Пустой запрос —
 * весь список. Без названий из файла (нет прав, ещё грузятся, ошибка) ищем только по проектам:
 * названия из справочника тогда тоже не берём.
 */
export function createProjectSearch(catalog: readonly CatalogSource[] = [], names: SourceNames = {}): (query: string) => FoundProject[] {
  const index = projectSources(Object.keys(names).length ? catalog : [], names);
  return query => {
    const match = searchMatcher(query);
    const byName: FoundProject[] = [];
    const bySource: FoundProject[] = [];
    for (const project of PROJECT_LIST) {
      if (match.empty || match.text(project.label)) { byName.push({ project }); continue; }
      const found = new Map<string, string>();
      for (const names of index.get(project.value) ?? []) {
        const name = names.find(n => match.source(n, project.label));
        if (name) found.set(normalizeSearch(name), name);
      }
      if (found.size) bySource.push({ project, sources: [...found.values()] });
    }
    return [...byName, ...bySource];
  };
}
