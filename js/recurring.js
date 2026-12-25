/**
 * Movimentos recorrentes em falta. Igual a `Sources/Analysis/RecurringGenerator.swift`:
 * o `id` depende só da regra e do mês, por isso o Mac e o iPhone nunca duplicam.
 */
import { lisbonDate, lisbonNoon } from './format.js';

const MAX_MONTHS = 600;

/** Identificador de uma ocorrência (SHA-256 de `regra|ano-mês`, em forma de UUID). */
export async function occurrenceId(ruleId, year, month) {
  const text = new TextEncoder().encode(`${ruleId.toUpperCase()}|${year}-${month}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', text)).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** Movimentos que faltam criar até hoje. `entries` é o mapa de todos, incluindo os eliminados. */
export async function missingEntries(rules, entries, now = Date.now() / 1000) {
  const today = lisbonDate(now);
  const endOfToday = lisbonNoon(today.year, today.month, today.day) + 12 * 3600;
  const result = [];

  for (const rule of rules) {
    if (!rule.isActive || rule.isDeleted) continue;
    const start = lisbonDate(rule.startDate);
    const firstDay = lisbonNoon(start.year, start.month, start.day);
    // O último dia conta todo, seja qual for a hora guardada.
    const end = rule.endDate === undefined ? null : lisbonDate(rule.endDate);
    const lastDate = end ? lisbonNoon(end.year, end.month, end.day) : Infinity;
    // Contam os meses mais recentes, para que uma regra antiga chegue sempre a hoje.
    const first = Math.max(start.year * 12 + start.month - 1, today.year * 12 + today.month - MAX_MONTHS);
    let year = Math.floor(first / 12);
    let month = (first % 12) + 1;

    for (let count = 0; count < MAX_MONTHS; count += 1) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const date = lisbonNoon(year, month, Math.min(rule.dayOfMonth, lastDay));
      if (date >= endOfToday) break;

      if (date >= firstDay && date <= lastDate) {
        const id = await occurrenceId(rule.id, year, month);
        if (!entries.has(id)) {
          const entry = {
            id, kind: rule.kind, amountCents: rule.amountCents, date, category: rule.category, note: rule.note,
            isDeleted: false,
          };
          if (rule.accountId) entry.accountId = rule.accountId;
          if (rule.personId) entry.personId = rule.personId;
          if (rule.subcategory) entry.subcategory = rule.subcategory;
          result.push(entry);
        }
      }
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
  }
  return result;
}
