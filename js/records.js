/**
 * Registos sincronizados e a sua leitura. Iguais aos modelos de `Sources/Models/`.
 *
 * Nada do que vem de um ficheiro é de confiança: um registo com campos em falta ou de tipo errado
 * é ignorado, e os valores são ajustados aos limites, tal como `sanitized()` na app do Mac.
 */
import { MAX_CENTS, MAX_DATE, MAX_LINE_LENGTH, MAX_TEXT_LENGTH, MIN_DATE, clamp } from './limits.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tipos de movimento, pela ordem em que aparecem. */
export const ENTRY_KINDS = {
  expense: { label: 'Despesa', plural: 'Despesas' },
  income: { label: 'Receita', plural: 'Receitas' },
  investment: { label: 'Investimento', plural: 'Investimentos' },
};

/** Cada leitor devolve o valor ajustado, ou `undefined` se não for válido. */
const READERS = {
  // A app do Mac escreve os identificadores em maiúsculas.
  uuid: (v) => (typeof v === 'string' && UUID.test(v) ? v.toUpperCase() : undefined),
  text: (v) => (typeof v === 'string' ? [...v.slice(0, MAX_TEXT_LENGTH * 2)].slice(0, MAX_TEXT_LENGTH).join('') : undefined),
  cents: (v) => (Number.isInteger(v) ? clamp(v, -MAX_CENTS, MAX_CENTS) : undefined),
  day: (v) => (Number.isInteger(v) ? clamp(v, 1, 31) : undefined),
  date: (v) => (Number.isFinite(v) ? clamp(v, MIN_DATE, MAX_DATE) : undefined),
  stamp: (v) => (Number.isFinite(v) ? v : undefined),
  flag: (v) => (typeof v === 'boolean' ? v : undefined),
  kind: (v) => (Object.hasOwn(ENTRY_KINDS, v) ? v : undefined),
};

const COMMON = { id: 'uuid', updatedAt: 'stamp', isDeleted: 'flag' };

/** Campos de cada coleção. Um `?` no fim indica um campo opcional. */
export const COLLECTIONS = {
  dispositivo: {
    ...COMMON, kind: 'kind', amountCents: 'cents', date: 'date', category: 'text', note: 'text',
    accountId: 'uuid?', personId: 'uuid?', projectId: 'uuid?', subcategory: 'text?',
  },
  // Com `parentId`, é uma subcategoria.
  categorias: { ...COMMON, name: 'text', kind: 'kind', parentId: 'uuid?' },
  contas: { ...COMMON, name: 'text', initialBalanceCents: 'cents' },
  transferencias: {
    ...COMMON, fromAccountId: 'uuid', toAccountId: 'uuid', amountCents: 'cents', date: 'date', note: 'text',
  },
  pessoas: { ...COMMON, name: 'text' },
  orcamentos: { ...COMMON, categoryName: 'text', limitCents: 'cents' },
  recorrentes: {
    ...COMMON, kind: 'kind', amountCents: 'cents', category: 'text', note: 'text', accountId: 'uuid?',
    personId: 'uuid?', dayOfMonth: 'day', startDate: 'date', endDate: 'date?', isActive: 'flag',
    subcategory: 'text?',
  },
  objetivos: { ...COMMON, name: 'text', targetCents: 'cents', savedCents: 'cents', targetDate: 'date?' },
  regras: { ...COMMON, keyword: 'text', categoryName: 'text', kind: 'kind', subcategoryName: 'text?' },
  projetos: {
    ...COMMON, name: 'text', note: 'text', budgetCents: 'cents?', startDate: 'date?', endDate: 'date?',
    isCompleted: 'flag',
  },
};

/**
 * Valida e ajusta um registo. Devolve `null` se não for utilizável.
 * Campos desconhecidos são mantidos: podem vir de uma versão mais recente da app.
 */
export function sanitize(collection, raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = { ...raw };
  for (const [field, type] of Object.entries(COLLECTIONS[collection])) {
    const optional = type.endsWith('?');
    if (optional && (record[field] === undefined || record[field] === null)) {
      delete record[field];
      continue;
    }
    const value = READERS[optional ? type.slice(0, -1) : type](record[field]);
    if (value === undefined) return null;
    record[field] = value;
  }
  return record;
}

/** Interpreta o texto `.jsonl` de uma coleção. Linhas inválidas são ignoradas e contadas. */
export function decodeLines(collection, text) {
  const records = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let record = null;
    if (line.length <= MAX_LINE_LENGTH) {
      try { record = sanitize(collection, JSON.parse(line)); } catch { /* linha danificada */ }
    }
    if (record) records.push(record); else skipped += 1;
  }
  return { records, skipped };
}

/** Converte registos em texto, pela mesma ordem que a app do Mac. */
export function encodeLines(records) {
  return [...records]
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1))
    .map((record) => `${JSON.stringify(record)}\n`)
    .join('');
}
