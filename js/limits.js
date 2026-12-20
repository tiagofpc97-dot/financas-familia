/** Limites de segurança. Iguais aos de `Sources/Security/InputLimits.swift`. */

export const MAX_CENTS = 100_000_000_000;
export const MAX_VAULT_BYTES = 100 * 1024 * 1024;
export const MAX_LINE_LENGTH = 64 * 1024;
export const MAX_TEXT_LENGTH = 4_000;
/** Avanço máximo aceite numa data de alteração, em segundos. */
export const MAX_CLOCK_SKEW = 24 * 60 * 60;
/** Datas aceites: de 1900 a 2200, em segundos. */
export const MIN_DATE = Date.UTC(1900, 0, 1) / 1000;
export const MAX_DATE = Date.UTC(2200, 0, 1) / 1000;

export const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
