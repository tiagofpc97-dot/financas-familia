/**
 * Cifra do cofre, com a WebCrypto do sistema. O formato é o de `Sources/Security/VaultCrypto.swift`
 * e está descrito em `docs/COFRE.md`. Uma alteração tem de ser feita nos dois lados.
 */
import { MAX_VAULT_BYTES } from './limits.js';

const FORMAT = 'financas-cofre';
const VERSION = 1;
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 5_000_000;
const NONCE_BYTES = 12;

const encoder = new TextEncoder();
const KEY_CONTEXT = encoder.encode('financas-cofre/1/chave');
const DATA_CONTEXT = encoder.encode('financas-cofre/1/dados');

/** Nome e reconhecimento dos ficheiros do cofre. */
export const vaultFileName = (device) => `cofre-${device}.json`;
export const isVaultFileName = (name) => /^cofre-.+\.json$/.test(name);

/** Erro com mensagem pronta a mostrar. */
export class VaultError extends Error {}

const damaged = () => new VaultError('O ficheiro do cofre está danificado ou foi alterado.');

function toBase64(bytes) {
  let binary = '';
  // Em blocos, porque `fromCharCode` tem um limite de argumentos.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text) {
  if (typeof text !== 'string') throw damaged();
  try { return Uint8Array.from(atob(text), (char) => char.charCodeAt(0)); } catch { throw damaged(); }
}

/** Interpreta a parte não cifrada do ficheiro e confirma o formato. */
export function parseVaultFile(text) {
  if (text.length > MAX_VAULT_BYTES) throw new VaultError('O ficheiro é demasiado grande.');
  let file;
  try { file = JSON.parse(text); } catch { throw new VaultError('Este ficheiro não é um cofre da Finanças Família.'); }
  if (file?.formato !== FORMAT || typeof file.chave !== 'object' || file.chave === null) {
    throw new VaultError('Este ficheiro não é um cofre da Finanças Família.');
  }
  if (file.versao !== VERSION) throw new VaultError('Este cofre foi criado por uma versão mais recente. Atualize a app.');
  return { header: cleanHeader(file.chave), data: file.dados };
}

/** Só os campos conhecidos do cabeçalho. `alteradaEm` falta nos cofres antigos. */
function cleanHeader({ sal, iteracoes, chaveProtegida, alteradaEm }) {
  const header = { sal, iteracoes, chaveProtegida };
  if (Number.isInteger(alteradaEm) && alteradaEm >= 0) header.alteradaEm = alteradaEm;
  return header;
}

/** Data da palavra-passe de um cabeçalho (os antigos contam como 0). */
export const changedAt = (header) => header.alteradaEm ?? 0;

/**
 * Lê a cópia do cabeçalho guardada dentro da parte cifrada (`_chave`), se for válida.
 * Só quem tem a chave de dados a consegue escrever, por isso serve para adotar uma palavra-passe nova.
 */
export function innerHeader(text) {
  if (typeof text !== 'string') return null;
  try {
    const header = cleanHeader(JSON.parse(text));
    const salt = fromBase64(header.sal);
    const wrapped = fromBase64(header.chaveProtegida);
    const valid = salt.length === 16 && wrapped.length === NONCE_BYTES + 32 + 16
      && Number.isInteger(header.iteracoes) && header.iteracoes >= MIN_ITERATIONS && header.iteracoes <= MAX_ITERATIONS;
    return valid ? header : null;
  } catch { return null; }
}

/** Decifra `nonce + conteúdo + selo`. Falha se alguma coisa tiver sido alterada. */
async function decrypt(key, combined, context) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: combined.subarray(0, NONCE_BYTES), additionalData: context },
    key, combined.subarray(NONCE_BYTES),
  ));
}

/**
 * Abre a chave de dados com a palavra-passe da família.
 * A chave devolvida não é extraível: nem o código da página consegue ler os bytes dela.
 */
export async function unlock(header, passphrase) {
  const salt = fromBase64(header.sal);
  const { iteracoes: iterations } = header;
  if (salt.length !== 16 || !Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw damaged();
  }
  const wrapped = fromBase64(header.chaveProtegida);
  // NFC: os acentos têm de ficar codificados como no Mac.
  const password = encoder.encode(passphrase.trim().normalize('NFC'));
  const base = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveKey']);
  const wrapping = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
  );
  let raw;
  try { raw = await decrypt(wrapping, wrapped, KEY_CONTEXT); } catch {
    throw new VaultError('A palavra-passe não abre este cofre.');
  }
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);
  return key;
}

/** Decifra os dados de um ficheiro já interpretado. */
export async function openData(key, data) {
  const combined = fromBase64(data);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await decrypt(key, combined, DATA_CONTEXT));
  } catch { throw damaged(); }
}

/** Cifra o conteúdo e devolve o texto do ficheiro. Cada gravação usa um nonce novo. */
export async function sealFile(key, header, text) {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: DATA_CONTEXT }, key, encoder.encode(text),
  ));
  const combined = new Uint8Array(NONCE_BYTES + sealed.length);
  combined.set(nonce);
  combined.set(sealed, NONCE_BYTES);
  return JSON.stringify({ chave: header, dados: toBase64(combined), formato: FORMAT, versao: VERSION });
}
