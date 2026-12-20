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

/** Despesas por categoria, da maior para a menor. */
export function expensesByCategory(entries) {
  const sums = new Map();
  for (const entry of entries) {
    if (entry.kind !== 'expense') continue;
    const name = entry.category.trim() || 'Sem categoria';
    sums.set(name, (sums.get(name) ?? 0) + entry.amountCents);
  }
  return [...sums].map(([name, cents]) => ({ name, cents }))
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'pt'));
}

/** Anos com movimentos, do mais recente para o mais antigo, sempre com o atual. */
export function availableYears(entries, currentYear) {
  return [...new Set([currentYear, ...entries.map((entry) => lisbonDate(entry.date).year)])].sort((a, b) => b - a);
}
