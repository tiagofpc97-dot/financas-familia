/** Conteúdo dos ecrãs principais. Cada função devolve elementos prontos a mostrar. */
import { h, select } from './dom.js';
import { formatDay, formatMoney, lisbonDate, MONTHS } from './format.js';
import { ENTRY_KINDS } from './records.js';
import { availableYears, expensesByCategory, inPeriod, totals } from './summary.js';

const byDate = (a, b) => b.date - a.date || b.updatedAt - a.updatedAt;

/** Escolha do mês e do ano. `month` é `null` para o ano inteiro. */
function periodPicker(ledger, view, refresh) {
  const years = availableYears(ledger.list('dispositivo'), lisbonDate(Date.now() / 1000).year);
  return h('div', { class: 'period' },
    select({ 'aria-label': 'Mês', onchange: (event) => { view.month = Number(event.target.value) || null; refresh(); } },
      [['', 'Ano inteiro'], ...MONTHS.map((name, index) => [index + 1, name])], view.month),
    select({ 'aria-label': 'Ano', onchange: (event) => { view.year = Number(event.target.value); refresh(); } },
      years.map((year) => [year, year]), view.year));
}

/** Linha de um movimento. Tocar abre a edição. */
function entryRow(ledger, entry, onOpen) {
  const person = entry.personId && ledger.book.pessoas.get(entry.personId);
  const details = [formatDay(entry.date), person && !person.isDeleted && person.name, entry.note].filter(Boolean).join(' · ');
  return h('button', { type: 'button', class: 'row', onclick: () => onOpen(entry) },
    h('span', { class: 'row-text' }, h('strong', {}, entry.category || 'Sem categoria'), h('small', {}, details)),
    h('span', { class: `amount ${entry.kind}` }, `${entry.kind === 'income' ? '+' : '−'}${formatMoney(entry.amountCents)}`));
}

/** Painel: poupança, despesas por categoria e últimos movimentos. */
export function dashboard(ledger, view, refresh, onOpen) {
  const entries = ledger.list('dispositivo');
  const period = inPeriod(entries, view.year, view.month);
  const sum = totals(period);
  const categories = expensesByCategory(period);
  const largest = categories[0]?.cents || 1;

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
      categories.length === 0 ? h('p', { class: 'muted' }, 'Sem despesas neste período.') : categories.map(({ name, cents }) => {
        const bar = h('span', { class: 'bar-fill' });
        // Pela API de estilos, porque a política de segurança não permite estilos no HTML.
        bar.style.width = `${Math.max(2, (cents / largest) * 100)}%`;
        return h('div', { class: 'category' },
          h('span', {}, name),
          h('span', { class: 'muted' }, `${Math.round((cents / sum.expense) * 100)}%`),
          h('strong', {}, formatMoney(cents)),
          h('span', { class: 'bar' }, bar));
      })),
    h('section', { class: 'card' },
      h('h2', {}, 'Últimos movimentos'),
      entries.length === 0
        ? h('p', { class: 'muted' }, 'Ainda não há movimentos.')
        : entries.sort(byDate).slice(0, 5).map((entry) => entryRow(ledger, entry, onOpen))),
  ];
}

/** Lista de movimentos, com período, tipo e pesquisa. */
export function entriesScreen(ledger, view, refresh, onOpen) {
  const list = h('section', { class: 'card' });
  const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  const fill = () => {
    const query = fold(view.search);
    const found = inPeriod(ledger.list('dispositivo'), view.year, view.month)
      .filter((entry) => !view.kind || entry.kind === view.kind)
      .filter((entry) => !query || fold(`${entry.category} ${entry.note}`).includes(query))
      .sort(byDate);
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
        type: 'search', placeholder: 'Categoria ou nota', 'aria-label': 'Pesquisar', value: view.search,
        oninput: (event) => { view.search = event.target.value; fill(); },
      }),
      select({ 'aria-label': 'Tipo', onchange: (event) => { view.kind = event.target.value; fill(); } },
        [['', 'Todos'], ...Object.entries(ENTRY_KINDS).map(([kind, { plural }]) => [kind, plural])], view.kind)),
    list,
  ];
}
