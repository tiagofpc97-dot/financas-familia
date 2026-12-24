/** Totais por período. Iguais a `Sources/Analysis/PeriodSummary.swift`. */
import { lisbonDate } from './format.js';

/** Movimentos de um ano e, opcionalmente, de um mês. */
export function inPeriod(entries, year, month = null) {
  return entries.filter((entry) => {
    const date = lisbonDate(entry.date);
    return date.year === year && (month === null || date.month === month);
  });
}

/** Receitas, despesas, investimento e poupança (receitas menos despesas). */
export function totals(entries) {
  const sum = { income: 0, expense: 0, investment: 0 };
  for (const entry of entries) sum[entry.kind] += entry.amountCents;
  return { ...sum, savings: sum.income - sum.expense };
}

export const NO_CATEGORY = 'Sem categoria';
export const NO_SUBCATEGORY = 'Sem subcategoria';
export const NO_PERSON = 'Sem pessoa';

const categoryOf = (entry) => entry.category.trim() || NO_CATEGORY;
const byName = (a, b) => a.localeCompare(b, 'pt');
const add = (map, key, cents) => map.set(key, (map.get(key) ?? 0) + cents);

/** Compara nomes sem distinguir maiúsculas nem acentos, como `BudgetTracker.sameName` no Mac. */
export const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

/** Movimentos de uma categoria com a subcategoria no lugar dela. Igual a `CategoryAnalysis.bySubcategory`. */
export const bySubcategory = (entries, category) => entries
  .filter((entry) => fold(entry.category) === fold(category))
  .map((entry) => ({ ...entry, category: entry.subcategory || NO_SUBCATEGORY, subcategory: null }));

/**
 * Movimentos das categorias que têm alguma subcategoria: `Map` de categoria para movimentos, já com a
 * subcategoria no lugar dela. Igual a `CategoryAnalysis.divided`.
 */
export function divided(entries) {
  const names = new Set(entries.filter((entry) => entry.subcategory).map(categoryOf));
  const groups = new Map([...names].map((name) => [name, []]));
  for (const entry of entries) {
    groups.get(categoryOf(entry))?.push({ ...entry, category: entry.subcategory || NO_SUBCATEGORY, subcategory: null });
  }
  return groups;
}

/**
 * Linhas das subcategorias de uma categoria, com o mesmo cálculo (`compute`) das linhas principais.
 * Vazio se não houver nenhuma subcategoria. Igual a `CategoryAnalysis.children`.
 */
export function children(groups, category, compute) {
  const rows = compute(groups.get(category) ?? []);
  return rows.some((row) => (row.category ?? row.name) !== NO_SUBCATEGORY) ? rows : [];
}

/** Nomes sem repetições, por ordem alfabética. */
const uniqueNames = (names) => [...new Set(names.filter(Boolean))].sort(byName);

/** Categorias para filtrar: as definidas mais as usadas nos movimentos. Sem `kind`, junta todos os tipos. */
export const categoryNames = (categories, entries, kind = '') => uniqueNames([
  ...categories.filter((item) => !item.parentId && (!kind || item.kind === kind)).map(({ name }) => name),
  ...entries.filter((entry) => !kind || entry.kind === kind).map((entry) => entry.category.trim()),
]);

/** Subcategorias definidas de uma categoria. */
export function definedSubcategories(categories, category, kind = '') {
  const parents = new Set(categories
    .filter((item) => !item.parentId && (!kind || item.kind === kind) && fold(item.name) === fold(category))
    .map(({ id }) => id));
  return uniqueNames(categories.filter((item) => parents.has(item.parentId)).map(({ name }) => name));
}

/** Subcategorias para filtrar: as definidas mais as usadas nos movimentos dessa categoria. */
export const subcategoryNames = (categories, entries, category, kind = '') => uniqueNames([
  ...definedSubcategories(categories, category, kind),
  ...entries.filter((entry) => (!kind || entry.kind === kind) && fold(entry.category) === fold(category))
    .map((entry) => entry.subcategory),
]);

/** Filtro da lista de movimentos. Igual a `EntryFilter` no Mac. Critérios vazios aceitam tudo. */
export function filterEntries(entries, { kind = '', category = '', subcategory = '', search = '' }) {
  const query = fold(search);
  return entries.filter((entry) => (!kind || entry.kind === kind)
    && (!category || fold(entry.category) === fold(category))
    && (!subcategory || fold(entry.subcategory || NO_SUBCATEGORY) === fold(subcategory))
    && (!query || fold(`${entry.category} ${entry.subcategory ?? ''} ${entry.note}`).includes(query)));
}

/** Valores de um tipo (`expense` ou `income`) por categoria, do maior para o menor. */
export function byCategory(entries, kind) {
  const sums = new Map();
  for (const entry of entries) if (entry.kind === kind) add(sums, categoryOf(entry), entry.amountCents);
  return [...sums].map(([name, cents]) => ({ name, cents }))
    .sort((a, b) => b.cents - a.cents || byName(a.name, b.name));
}

/** Despesas por categoria, da maior para a menor. */
export const expensesByCategory = (entries) => byCategory(entries, 'expense');

/**
 * Tabela categoria × pessoa. Igual a `CategoryAnalysis.byCategoryAndPerson` no Mac.
 *
 * @param people `Map` de id para pessoa (as eliminadas contam como "Sem pessoa")
 * @returns `{ people, rows: [{ category, byPerson: Map, total }], personTotals: Map, total }`
 */
export function byCategoryAndPerson(entries, people, kind) {
  const cells = new Map();
  const personTotals = new Map();
  for (const entry of entries) {
    if (entry.kind !== kind) continue;
    const person = people.get(entry.personId);
    const name = person && !person.isDeleted ? person.name : NO_PERSON;
    const category = categoryOf(entry);
    if (!cells.has(category)) cells.set(category, new Map());
    add(cells.get(category), name, entry.amountCents);
    add(personTotals, name, entry.amountCents);
  }
  const rows = [...cells].map(([category, byPerson]) => ({
    category, byPerson, total: [...byPerson.values()].reduce((sum, cents) => sum + cents, 0),
  })).sort((a, b) => b.total - a.total || byName(a.category, b.category));
  const ordered = [...personTotals.keys()].sort((a, b) => personTotals.get(b) - personTotals.get(a) || byName(a, b));
  const total = [...personTotals.values()].reduce((sum, cents) => sum + cents, 0);
  return { people: ordered, rows, personTotals, total };
}

/** Cada categoria mês a mês num ano: `[{ category, months: [12 valores], total }]`, da maior para a menor. */
export function monthlyByCategory(entries, kind, year) {
  const sums = new Map();
  for (const entry of inPeriod(entries, year)) {
    if (entry.kind !== kind) continue;
    const category = categoryOf(entry);
    if (!sums.has(category)) sums.set(category, new Array(12).fill(0));
    sums.get(category)[lisbonDate(entry.date).month - 1] += entry.amountCents;
  }
  return [...sums].map(([category, months]) => ({ category, months, total: months.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || byName(a.category, b.category));
}

/**
 * Cada categoria em dois anos (o ano inteiro ou o mesmo mês): `[{ category, current, previous }]`,
 * ordenadas pelo maior dos dois valores.
 */
export function betweenYears(entries, kind, year, otherYear, month = null) {
  const totalsOf = (y) => new Map(byCategory(inPeriod(entries, y, month), kind).map(({ name, cents }) => [name, cents]));
  const current = totalsOf(year);
  const previous = totalsOf(otherYear);
  return [...new Set([...current.keys(), ...previous.keys()])]
    .map((category) => ({ category, current: current.get(category) ?? 0, previous: previous.get(category) ?? 0 }))
    .sort((a, b) => Math.max(b.current, b.previous) - Math.max(a.current, a.previous) || byName(a.category, b.category));
}

/** Anos com movimentos, do mais recente para o mais antigo, sempre com o atual. */
export function availableYears(entries, currentYear) {
  return [...new Set([currentYear, ...entries.map((entry) => lisbonDate(entry.date).year)])].sort((a, b) => b - a);
}
