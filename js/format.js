/** Dinheiro e datas. Valores em cêntimos; datas agrupadas pelo calendário de Lisboa. */
import { MAX_CENTS } from './limits.js';

const euros = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });
const lisbonParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});
const clock = new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' });

export const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto',
  'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

export const formatMoney = (cents) => euros.format(cents / 100);
const wholeEuros = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, minimumFractionDigits: 0 });
/** Valor sem cêntimos, para tabelas com muitas colunas. */
export const formatWholeMoney = (cents) => wholeEuros.format(Math.round(cents / 100));
export const formatTime = (milliseconds) => clock.format(new Date(milliseconds));

/** Converte "12,50" em 1250. Devolve `null` se não for um valor positivo e aceitável. */
export function parseMoney(text) {
  const clean = text.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return cents > 0 && cents <= MAX_CENTS ? cents : null;
}

/** Texto para um campo de valor, por exemplo "12,50". */
export const editableMoney = (cents) => (cents / 100).toFixed(2).replace('.', ',');

/** Ano, mês (1 a 12), dia e hora em Lisboa de uma data em segundos. */
export function lisbonDate(seconds) {
  const parts = {};
  for (const { type, value } of lisbonParts.formatToParts(new Date(seconds * 1000))) parts[type] = Number(value);
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour };
}

/** Dia e mês abreviado, por exemplo "20 dez.", como na app do Mac. */
export function formatDay(seconds) {
  const { day, month } = lisbonDate(seconds);
  return `${day} ${MONTHS[month - 1].slice(0, 3).toLowerCase()}.`;
}

/** Meio-dia em Lisboa, em segundos, com ou sem hora de verão. */
export function lisbonNoon(year, month, day) {
  const guess = Date.UTC(year, month - 1, day, 12) / 1000;
  return guess - (lisbonDate(guess).hour - 12) * 3600;
}

/** Data para `<input type="date">`, e o inverso. */
export function toInputDate(seconds) {
  const { year, month, day } = lisbonDate(seconds);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function fromInputDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return match ? lisbonNoon(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}
