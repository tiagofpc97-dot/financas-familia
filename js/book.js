/**
 * O "livro": todos os registos conhecidos, por coleção e por `id`, incluindo os eliminados.
 * As regras de junção são as de `Sources/Sync/SyncMerger.swift`.
 */
import { MAX_CLOCK_SKEW } from './limits.js';
import { COLLECTIONS, decodeLines, encodeLines } from './records.js';

const nowInSeconds = () => Date.now() / 1000;

/** Uma data de alteração muito no futuro não é de confiança. */
const isTrusted = (record, now) => record.updatedAt <= now + MAX_CLOCK_SKEW;

/** O registo tem o campo das subcategorias (ver `SyncRecord.hasSubcategoryData`). */
const hasSubcategoryData = (record) => Boolean(record.subcategory ?? record.subcategoryName ?? record.parentId);

/**
 * Indica se `candidate` deve substituir `current`. Em empate, ganha a eliminação e, a seguir, a versão com
 * subcategoria: as versões até à 2.4 do Mac regravam os registos sem ela e com a mesma data.
 */
export function isNewer(candidate, current, now = nowInSeconds()) {
  const trusted = isTrusted(candidate, now);
  if (trusted !== isTrusted(current, now)) return trusted;
  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt;
  if (candidate.isDeleted !== current.isDeleted) return candidate.isDeleted;
  return hasSubcategoryData(candidate) && !hasSubcategoryData(current);
}

/** Livro vazio. */
export function emptyBook() {
  return Object.fromEntries(Object.keys(COLLECTIONS).map((name) => [name, new Map()]));
}

/** Junta `source` a `target`, ficando com a versão mais recente de cada registo. */
export function mergeInto(target, source) {
  for (const name of Object.keys(COLLECTIONS)) {
    for (const [id, record] of source[name]) {
      const current = target[name].get(id);
      if (!current || isNewer(record, current)) target[name].set(id, record);
    }
  }
}

/** Chaves (`coleção|id`) e datas dos registos de `book` que `other` não tem ou tem desatualizados. */
export function missingIn(other, book) {
  const missing = new Map();
  for (const name of Object.keys(COLLECTIONS)) {
    for (const [id, record] of book[name]) {
      const theirs = other[name].get(id);
      if (!theirs || isNewer(record, theirs)) missing.set(`${name}|${id}`, record.updatedAt);
    }
  }
  return missing;
}

/** Registos ativos de uma coleção. */
export const active = (book, name) => [...book[name].values()].filter((record) => !record.isDeleted);

/**
 * Grava uma alteração no livro, sempre com data posterior à da versão que substitui
 * (o relógio do outro dispositivo pode estar adiantado).
 */
export function put(book, name, record, now = nowInSeconds()) {
  const current = book[name].get(record.id);
  const updatedAt = current && isTrusted(current, now) ? Math.max(now, current.updatedAt + 0.001) : now;
  const saved = { ...record, updatedAt };
  book[name].set(record.id, saved);
  return saved;
}

/** Secção com a cópia autenticada do cabeçalho do cofre (ver `VaultStorage.swift`). */
export const HEADER_SECTION = '_chave';

/** Conteúdo de um ficheiro do cofre, por cifrar: texto `.jsonl` por coleção e o cabeçalho. */
export function encodeBook(book, header = null) {
  const sections = {};
  if (header) sections[HEADER_SECTION] = JSON.stringify(header);
  for (const name of Object.keys(COLLECTIONS)) {
    if (book[name].size > 0) sections[name] = encodeLines(book[name].values());
  }
  return JSON.stringify(sections);
}

/** Interpreta o conteúdo decifrado de um ficheiro do cofre. `header` é o texto da cópia do cabeçalho. */
export function decodeBook(text) {
  const sections = JSON.parse(text);
  const book = emptyBook();
  let skipped = 0;
  for (const name of Object.keys(COLLECTIONS)) {
    if (!Object.hasOwn(sections, name) || typeof sections[name] !== 'string') continue;
    const decoded = decodeLines(name, sections[name]);
    skipped += decoded.skipped;
    for (const record of decoded.records) {
      const current = book[name].get(record.id);
      if (!current || isNewer(record, current)) book[name].set(record.id, record);
    }
  }
  return { book, skipped, header: sections[HEADER_SECTION] ?? null };
}
