/** Formulário de movimento: criar, editar e eliminar. */
import { field, h, select } from './dom.js';
import { editableMoney, fromInputDate, parseMoney, toInputDate } from './format.js';
import { ENTRY_KINDS } from './records.js';

const byName = (a, b) => a.name.localeCompare(b.name, 'pt');

/**
 * @param entry movimento a editar, ou `null` para criar um novo
 * @param onDone chamado depois de gravar, eliminar ou cancelar
 */
export function entryForm(ledger, entry, onDone) {
  let kind = entry?.kind ?? 'expense';
  const amount = h('input', {
    type: 'text', inputmode: 'decimal', placeholder: '0,00', class: 'amount-input', autocomplete: 'off',
    value: entry ? editableMoney(entry.amountCents) : '',
  });
  const date = h('input', { type: 'date', value: toInputDate(entry?.date ?? Date.now() / 1000) });
  const note = h('input', { type: 'text', maxlength: 500, value: entry?.note ?? '' });
  const error = h('p', { class: 'error', role: 'alert' });

  // Só se podem escolher categorias criadas pelo utilizador, como no Mac.
  const categoryField = h('div');
  let category;
  const fillCategories = () => {
    const names = ledger.list('categorias').filter((item) => item.kind === kind).sort(byName).map(({ name }) => [name, name]);
    category = select({}, [['', names.length ? 'Escolher…' : 'Sem categorias: crie-as no Mac'], ...names], category?.value ?? entry?.category);
    categoryField.replaceChildren(field('Categoria', category));
  };
  fillCategories();

  const kinds = h('fieldset', { class: 'segments' }, h('legend', { class: 'visually-hidden' }, 'Tipo'),
    Object.entries(ENTRY_KINDS).map(([value, { label }]) => h('label', {},
      h('input', { type: 'radio', name: 'kind', value, checked: value === kind, onchange: () => { kind = value; fillCategories(); } }),
      h('span', {}, label))));

  /** Lista opcional (pessoa, conta ou projeto), só se houver alguma coisa para escolher. */
  const optional = (label, collection, key, none, isAvailable = () => true) => {
    const items = ledger.list(collection).filter((item) => isAvailable(item) || item.id === entry?.[key]).sort(byName);
    if (items.length === 0) return { key, element: null, value: () => entry?.[key] };
    const control = select({}, [['', none], ...items.map(({ id, name }) => [id, name])], entry?.[key]);
    return { key, element: field(label, control), value: () => control.value || undefined };
  };
  const extras = [
    optional('Quem', 'pessoas', 'personId', 'Sem pessoa'),
    optional('Conta', 'contas', 'accountId', 'Sem conta'),
    optional('Projeto', 'projetos', 'projectId', 'Sem projeto', (project) => !project.isCompleted),
  ];

  const submit = async (event) => {
    event.preventDefault();
    const amountCents = parseMoney(amount.value);
    const day = fromInputDate(date.value);
    if (amountCents === null) { error.textContent = 'Escreva um valor válido, por exemplo 12,50.'; return; }
    if (day === null) { error.textContent = 'Escolha a data.'; return; }
    if (!category.value) { error.textContent = 'Escolha uma categoria.'; return; }
    const record = {
      ...entry, id: entry?.id ?? crypto.randomUUID().toUpperCase(), kind, amountCents, category: category.value,
      note: note.value.trim(),
      // Sem mudar o dia, mantém a hora original.
      date: entry && toInputDate(entry.date) === date.value ? entry.date : day,
    };
    for (const { key, value } of extras) record[key] = value();
    try { await ledger.saveRecord('dispositivo', record); onDone(); } catch (problem) { error.textContent = problem.message; }
  };

  const remove = async () => {
    if (!confirm('Eliminar este movimento? A eliminação propaga-se aos outros dispositivos.')) return;
    try { await ledger.deleteRecord('dispositivo', entry.id); onDone(); } catch (problem) { error.textContent = problem.message; }
  };

  return h('form', { class: 'stack', onsubmit: submit },
    h('h2', {}, entry ? 'Editar movimento' : 'Novo movimento'),
    kinds, field('Valor (€)', amount), categoryField, field('Data', date), field('Nota (opcional)', note),
    extras.map(({ element }) => element), error,
    h('button', { type: 'submit', class: 'button primary' }, entry ? 'Guardar' : 'Adicionar'),
    h('button', { type: 'button', class: 'button outline', onclick: onDone }, 'Cancelar'),
    entry && h('button', { type: 'button', class: 'button danger', onclick: remove }, 'Eliminar'));
}
