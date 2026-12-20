/**
 * Palavra-passe para abrir a app neste iPhone. Equivale a `AppLock` no Mac.
 *
 * Guarda-se só um verificador (PBKDF2-SHA256 com sal aleatório), nunca a palavra-passe.
 * É uma barreira para quem pegue no iPhone desbloqueado: não cifra nada (os dados já estão cifrados
 * com a chave do cofre). As tentativas erradas ficam guardadas, para que fechar a app não apague a espera.
 */
import * as database from './database.js';

/** Comprimento mínimo, em caracteres (sem espaços nas pontas). */
export const LOCK_MIN_LENGTH = 4;
const ITERATIONS = 600_000;
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 5_000_000;
const encoder = new TextEncoder();

const normalized = (password) => password.trim().normalize('NFC');

async function derive(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(normalized(password)), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
}

/** Verificador de uma palavra-passe nova. */
export async function makeSecret(password, iterations = ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { sal: salt, iteracoes: iterations, verificador: await derive(password, salt, iterations) };
}

/** Indica se a palavra-passe corresponde ao verificador. A comparação demora sempre o mesmo tempo. */
export async function matches(secret, password) {
  const { sal, iteracoes, verificador } = secret ?? {};
  if (!(sal instanceof Uint8Array) || sal.length !== 16 || !(verificador instanceof Uint8Array) || verificador.length !== 32
    || !Number.isInteger(iteracoes) || iteracoes < MIN_ITERATIONS || iteracoes > MAX_ITERATIONS) return false;
  const derived = await derive(password, sal, iteracoes);
  let difference = 0;
  for (let index = 0; index < 32; index += 1) difference |= derived[index] ^ verificador[index];
  return difference === 0;
}

/** Espera depois de `failures` tentativas erradas: a partir da terceira, 2, 4, 8… segundos, até 5 minutos. */
export const delayAfter = (failures) => (failures < 3 ? 0 : Math.min(2 ** Math.max(failures - 2, 1), 300) * 1000);

/** Estado do bloqueio, guardado no IndexedDB. */
export class AppLock {
  #secret = null;
  failures = 0;
  /** Momento (ms) a partir do qual se pode tentar de novo. */
  retryAt = 0;

  get enabled() { return this.#secret !== null; }

  async load() {
    const saved = await database.load('appLock', 'lockFailures', 'lockRetryAt');
    this.#secret = saved.appLock ?? null;
    this.failures = saved.lockFailures ?? 0;
    this.retryAt = saved.lockRetryAt ?? 0;
  }

  /** Tenta desbloquear. Devolve `true`, `false` (errada) ou o número de segundos a esperar. */
  async unlock(password) {
    const wait = this.retryAt - Date.now();
    if (wait > 0) return Math.ceil(wait / 1000);
    const ok = await matches(this.#secret, password);
    this.failures = ok ? 0 : this.failures + 1;
    this.retryAt = ok ? 0 : Date.now() + delayAfter(this.failures);
    await database.save({ lockFailures: this.failures, lockRetryAt: this.retryAt });
    return ok;
  }

  /** Cria ou muda a palavra-passe. Para mudar, pede a atual. */
  async set(current, password, confirmation) {
    if (normalized(password).length < LOCK_MIN_LENGTH) throw new Error(`A palavra-passe tem de ter pelo menos ${LOCK_MIN_LENGTH} caracteres.`);
    if (password !== confirmation) throw new Error('As duas palavras-passe novas não são iguais.');
    if (this.enabled && !(await matches(this.#secret, current))) throw new Error('A palavra-passe atual não está certa.');
    this.#secret = await makeSecret(password);
    this.failures = 0;
    this.retryAt = 0;
    await database.save({ appLock: this.#secret, lockFailures: 0, lockRetryAt: 0 });
  }

  /** Retira a palavra-passe, depois de confirmar a atual. */
  async remove(current) {
    if (!(await matches(this.#secret, current))) throw new Error('A palavra-passe atual não está certa.');
    this.#secret = null;
    await database.remove(['appLock', 'lockFailures', 'lockRetryAt']);
  }
}
