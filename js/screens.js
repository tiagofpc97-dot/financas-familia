/** Conteúdo dos ecrãs principais. Cada função devolve elementos prontos a mostrar. */
import { h, select } from './dom.js';
import { formatDay, formatMoney, formatWholeMoney, lisbonDate, MONTHS } from './format.js';
import { ENTRY_KINDS } from './records.js';
import {
  availableYears, betweenYears, byCategory, byCategoryAndPerson, bySubcategory, categoryNames, children, divided, expensesByCategory,
  filterEntries, inPeriod, monthlyByCategory, NO_CATEGORY, NO_SUBCATEGORY, subcategoryNames, totals,
} from './summary.js';

/** Do mais recente para o mais antigo; com a mesma data, o alterado há menos tempo e, por fim, o id. */
const byDate = (a, b) => b.date - a.date || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Escolha do mês e do ano. `month` é `null` para o ano inteiro. */
function periodPicker(ledger, view, refresh) {
  const years = availableYears(ledger.list('dispositivo'), lisbonDate(Date.now() / 1000).year);
  return h('div', { class: 'period' },
    select({ 'aria-label': 'Mês', onchange: (event) => { view.month = Number(event.target.value) || null; refresh(); } },
      [['', 'Ano inteiro'], ...MONTHS.map((name, index) => [index + 1, name])], view.month),
    select({ 'aria-label': 'Ano', onchange: (event) => { view.year = Number(event.target.value); refresh(); } },
      years.map((year) => [year, year]), view.year));
}

/** Barras por categoria, com percentagem e valor. */
function categoryBars(categories, kind = 'expense', { inside = () => [], expand = null } = {}) {
  const largest = categories[0]?.cents || 1;
  const total = categories.reduce((sum, { cents }) => sum + cents, 0) || 1;
  const row = (name, cents, sub = false) => {
    const bar = h('span', { class: `bar-fill ${kind}` });
    // Pela API de estilos, porque a política de segurança não permite estilos no HTML.
    bar.style.width = `${Math.max(2, (cents / largest) * 100)}%`;
    return h('div', { class: sub ? 'category sub' : 'category' },
      h('span', {}, name),
      h('span', { class: 'muted' }, `${Math.round((cents / total) * 100)}%`),
      h('strong', {}, formatMoney(cents)),
      h('span', { class: 'bar' }, bar));
  };
  return categories.flatMap(({ name, cents }) => {
    const subrows = inside(name).map((item) => row(item.name, item.cents, true));
    return [row(subrows.length > 0 ? expand(name, subrows) : name, cents), ...subrows];
  });
}

/** Texto da categoria e da subcategoria, por exemplo "Casa › Água". */
const categoryLabel = (entry) => [entry.category || NO_CATEGORY, entry.subcategory].filter(Boolean).join(' › ');

/** Linha de um movimento. Tocar abre a edição. */
function entryRow(ledger, entry, onOpen) {
  const person = entry.personId && ledger.book.pessoas.get(entry.personId);
  const details = [formatDay(entry.date), person && !person.isDeleted && person.name, entry.note].filter(Boolean).join(' · ');
  return h('button', { type: 'button', class: 'row', onclick: () => onOpen(entry) },
    h('span', { class: 'row-text' }, h('strong', {}, categoryLabel(entry)), h('small', {}, details)),
    h('span', { class: `amount ${entry.kind}` }, `${entry.kind === 'income' ? '+' : '−'}${formatMoney(entry.amountCents)}`));
}

/** Painel: poupança, despesas por categoria e últimos movimentos. */
export function dashboard(ledger, view, refresh, onOpen) {
  const entries = ledger.list('dispositivo');
  const period = inPeriod(entries, view.year, view.month);
  const sum = totals(period);
  const categories = expensesByCategory(period);

  const stat = (label, cents, kind) => h('div', { class: 'stat' },
    h('small', { class: `dot ${kind}` }, label), h('strong', {}, formatMoney(cents)));

  return [
    h('header', {}, h('h1', {}, 'Painel'), periodPicker(ledger, view, refresh)),
    h('section', { class: 'card' },
      h('small', {}, 'Poupança'),
      h('p', { class: `hero${sum.savings < 0 ? ' negative' : ''}` }, formatMoney(sum.savings)),
      h('div', { class: 'stats' },
        stat('Receitas', sum.income, 'income'), stat('Despesas', sum.expense, 'expense'),
        stat('Investido', sum.investment, 'investment'))),
    h('section', { class: 'card' },
      h('h2', {}, 'Para onde vai o dinheiro'),
      categories.length === 0 ? h('p', { class: 'muted' }, 'Sem despesas neste período.') : categoryBars(categories)),
    h('section', { class: 'card' },
      h('h2', {}, 'Últimos movimentos'),
      entries.length === 0
        ? h('p', { class: 'muted' }, 'Ainda não há movimentos.')
        : entries.sort(byDate).slice(0, 5).map((entry) => entryRow(ledger, entry, onOpen))),
  ];
}

/** Lista de movimentos, com período, tipo, categoria, subcategoria e pesquisa. */
export function entriesScreen(ledger, view, refresh, onOpen) {
  const list = h('section', { class: 'card' });
  const all = ledger.list('dispositivo');
  const categories = ledger.list('categorias');

  // Uma escolha que deixou de existir (outro tipo, outro cofre) não pode ficar a esconder movimentos.
  const names = categoryNames(categories, all, view.kind);
  if (!names.includes(view.category)) view.category = '';
  const subnames = view.category ? subcategoryNames(categories, all, view.category, view.kind) : [];
  if (![NO_SUBCATEGORY, ...subnames].includes(view.subcategory) || subnames.length === 0) view.subcategory = '';

  const fill = () => {
    const found = filterEntries(inPeriod(all, view.year, view.month), view).sort(byDate);
    list.replaceChildren(
      h('p', { class: 'muted' }, found.length === 1 ? '1 movimento' : `${found.length} movimentos`),
      ...found.map((entry) => entryRow(ledger, entry, onOpen)),
    );
  };
  fill();

  return [
    h('header', {}, h('h1', {}, 'Movimentos'), periodPicker(ledger, view, refresh)),
    h('div', { class: 'filters' },
      h('input', {
        type: 'search', placeholder: 'Pesquisar', 'aria-label': 'Pesquisar', value: view.search,
        oninput: (event) => { view.search = event.target.value; fill(); },
      }),
      select({ 'aria-label': 'Tipo', onchange: (event) => { view.kind = event.target.value; refresh(); } },
        [['', 'Todos'], ...Object.entries(ENTRY_KINDS).map(([kind, { plural }]) => [kind, plural])], view.kind)),
    h('div', { class: 'filters split' },
      select({ 'aria-label': 'Categoria',
        onchange: (event) => { view.category = event.target.value; view.subcategory = ''; refresh(); } },
      [['', 'Categoria'], ...names.map((name) => [name, name])], view.category),
      subnames.length > 0 && select({ 'aria-label': 'Subcategoria',
        onchange: (event) => { view.subcategory = event.target.value; fill(); } },
      [['', 'Subcategoria'], ...[...subnames, NO_SUBCATEGORY].map((name) => [name, name])], view.subcategory)),
    list,
  ];
}

// MARK: Análise

const SHORT_MONTHS = MONTHS.map((name) => name.slice(0, 3));

/**
 * Nome de uma categoria que mostra ou esconde as linhas das subcategorias ao tocar.
 * `open` guarda as que estão à vista, para se manterem ao mudar de período.
 */
function expander(open, key, name, rows) {
  const show = () => { for (const row of rows) row.hidden = !open.has(key); };
  show();
  return h('button', { type: 'button', class: 'expander', 'aria-expanded': String(open.has(key)),
    onclick: (event) => {
      if (!open.delete(key)) open.add(key);
      event.currentTarget.setAttribute('aria-expanded', String(open.has(key)));
      show();
    } }, name);
}

/**
 * Tabela com rolagem horizontal. `head` e `rows` são listas de células (texto ou `[texto, classe]`).
 * `inside(nome)` dá as linhas das subcategorias e `expand(nome, linhas)` o botão que as mostra.
 */
function table(head, rows, { foot = null, inside = () => [], expand = null } = {}) {
  const cell = (tag) => (value) => (Array.isArray(value) ? h(tag, { class: value[1] }, value[0]) : h(tag, {}, value));
  const line = (row, sub = false) => h('tr', { class: sub && 'sub' }, row.map(cell('td')));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
    h('thead', {}, h('tr', {}, head.map(cell('th')))),
    h('tbody', {}, rows.flatMap(([name, ...values]) => {
      const subrows = inside(name).map((row) => line(row, true));
      return [line([subrows.length > 0 ? expand(name, subrows) : name, ...values]), ...subrows];
    })),
    foot && h('tfoot', {}, h('tr', {}, foot.map(cell('td'))))));
}

const dash = (cents, format = formatMoney) => (cents === 0 ? ['—', 'muted'] : format(cents));

/** Variação com sinal e a cor certa (subir despesas é mau; subir receitas é bom). */
function difference(current, previous, kind) {
  const delta = current - previous;
  const good = kind === 'income' ? delta > 0 : delta < 0;
  const tone = delta === 0 ? 'muted' : good ? 'good' : 'bad';
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  const percent = previous === 0 ? '—' : `${delta >= 0 ? '+' : '−'}${Math.round(Math.abs(delta / previous) * 100)}%`;
  return [[`${sign}${formatMoney(Math.abs(delta))}`, tone], [percent, tone]];
}

/**
 * Análise por categoria: distribuição, por pessoa, ao longo do ano e entre anos.
 * Escolhendo uma categoria, mostra o mesmo para as suas subcategorias.
 */
export function analysisScreen(ledger, view, refresh) {
  const all = ledger.list('dispositivo');
  const kind = view.analysisKind;
  const categories = ledger.list('categorias');
  const divisible = categoryNames(categories, all, kind)
    .filter((name) => subcategoryNames(categories, all, name, kind).length > 0);
  if (!divisible.includes(view.analysisCategory)) view.analysisCategory = '';
  const chosen = view.analysisCategory;
  const entries = chosen ? bySubcategory(all, chosen) : all;
  const column = chosen ? 'Subcategoria' : 'Categoria';
  const phrase = chosen ? `por subcategoria de “${chosen}”` : 'por categoria';
  const plural = kind === 'income' ? 'Receitas' : 'Despesas';
  const none = h('p', { class: 'muted' }, `Sem ${plural.toLowerCase()} neste período.`);
  const label = view.month ? `${MONTHS[view.month - 1]} de ${view.year}` : String(view.year);
  const period = inPeriod(entries, view.year, view.month);

  // Cada cartão calcula as linhas principais e, com os mesmos cálculos, as das subcategorias.
  const sharesOf = (list) => byCategory(list, kind);
  const peopleOf = (list) => byCategoryAndPerson(list, ledger.book.pessoas, kind);
  const monthlyOf = (list) => monthlyByCategory(list, kind, view.year);
  const inPeriodGroups = divided(period);
  const groups = divided(entries);
  /** Opções para expandir as categorias de um cartão. */
  const expandable = (card, from, compute, cells = (row) => row) => ({
    inside: (name) => children(from, name, compute).map(cells),
    expand: (name, rows) => expander(view.expanded, `${card}|${name}`, name, rows),
  });

  const shares = sharesOf(period);
  const people = peopleOf(period);
  const monthly = monthlyOf(entries);
  const years = availableYears(all, lisbonDate(Date.now() / 1000).year).filter((year) => year !== view.year);
  if (!years.includes(view.year - 1)) years.push(view.year - 1);
  years.sort((a, b) => b - a);
  const otherYear = years.includes(view.otherYear) ? view.otherYear : view.year - 1;
  const comparedOf = (list) => betweenYears(list, kind, view.year, otherYear, view.month);
  const compared = comparedOf(entries);

  const personCells = (row) => [row.category, ...people.people.map((name) => dash(row.byPerson.get(name) ?? 0)),
    [formatMoney(row.total), 'strong']];
  const monthCells = (row) => [row.category, ...row.months.map((cents) => dash(cents, formatWholeMoney)),
    [formatWholeMoney(row.total), 'strong']];
  const yearCells = (row) => [row.category, [formatMoney(row.previous), 'muted'], formatMoney(row.current),
    ...difference(row.current, row.previous, kind)];

  return [
    h('header', {}, h('h1', {}, 'Análise'), periodPicker(ledger, view, refresh)),
    h('div', { class: 'segments', role: 'radiogroup', 'aria-label': 'Tipo' },
      [['expense', 'Despesas'], ['income', 'Receitas']].map(([value, text]) => h('label', {},
        h('input', { type: 'radio', name: 'analysis-kind', value, checked: kind === value,
          onchange: () => { view.analysisKind = value; refresh(); } }),
        h('span', {}, text)))),
    divisible.length > 0 && select({ 'aria-label': 'Categoria',
      onchange: (event) => { view.analysisCategory = event.target.value; refresh(); } },
    [['', 'Todas as categorias'], ...divisible.map((name) => [name, `${name}, por subcategoria`])], chosen),
    h('section', { class: 'card' },
      h('h2', {}, `${plural} ${phrase}`), h('p', { class: 'muted' }, label),
      shares.length === 0 ? none : categoryBars(shares, kind, expandable('share', inPeriodGroups, sharesOf))),
    h('section', { class: 'card' },
      h('h2', {}, `${plural} ${phrase} e pessoa`), h('p', { class: 'muted' }, label),
      people.rows.length === 0 ? none : table(
        [column, ...people.people, 'Total'],
        people.rows.map(personCells),
        { ...expandable('people', inPeriodGroups, (list) => peopleOf(list).rows, personCells),
          foot: [['Total', 'muted'], ...people.people.map((name) => formatMoney(people.personTotals.get(name))), [formatMoney(people.total), 'strong']] },
      )),
    h('section', { class: 'card' },
      h('h2', {}, `${plural} ao longo de ${view.year}`), h('p', { class: 'muted' }, `Cada ${column.toLowerCase()} mês a mês`),
      monthly.length === 0 ? none : table(
        [column, ...SHORT_MONTHS, 'Total'],
        monthly.map(monthCells), expandable('months', groups, monthlyOf, monthCells),
      )),
    h('section', { class: 'card stack' },
      h('h2', {}, `${plural} entre anos`),
      h('div', { class: 'filters' },
        h('span', { class: 'muted' }, `${view.month ? MONTHS[view.month - 1] : 'Ano inteiro'}: ${view.year} contra`),
        select({ 'aria-label': 'Ano de comparação', onchange: (event) => { view.otherYear = Number(event.target.value); refresh(); } },
          years.map((year) => [year, year]), otherYear)),
      compared.length === 0 ? none : table(
        [column, String(otherYear), String(view.year), 'Diferença', '%'],
        compared.map(yearCells), expandable('years', groups, comparedOf, yearCells),
      )),
  ];
}
