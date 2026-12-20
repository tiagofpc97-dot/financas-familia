/**
 * Ligação ao Dropbox, só com o que é preciso: listar, ler e escrever na pasta da própria app.
 *
 * A autorização usa PKCE sem redirecionamento: o Dropbox mostra um código e o utilizador cola-o na app.
 * Assim não há segredos no código, e funciona também com a app aberta a partir do ecrã principal.
 */
import { DROPBOX_APP_KEY } from './config.js';

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

/** JSON só com ASCII, porque vai num cabeçalho HTTP (nomes de ficheiros podem ter acentos). */
const headerJson = (value) => JSON.stringify(value)
  .replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Erro com mensagem pronta a mostrar. `needsLogin` indica que é preciso voltar a ligar a conta. */
export class DropboxError extends Error {
  constructor(message, needsLogin = false) {
    super(message);
    this.needsLogin = needsLogin;
  }
}

/** Onde fica o pedido de autorização em curso, para sobreviver a um recarregamento da página. */
const PENDING_LOGIN_KEY = 'financas.dropboxLogin';

/** Tempo máximo de um pedido em curso: depois disso começa-se um novo. */
const PENDING_LOGIN_MAX_AGE = 60 * 60 * 1000;

/** Armazenamento local, quando existe (não existe nos testes em Node). */
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

/** Pedido em curso, se ainda for recente. */
function pendingVerifier() {
  try {
    const saved = JSON.parse(storage()?.getItem(PENDING_LOGIN_KEY) ?? 'null');
    if (typeof saved?.verifier === 'string' && Date.now() - saved.createdAt < PENDING_LOGIN_MAX_AGE) return saved.verifier;
  } catch { /* valor estragado: começa-se um pedido novo */ }
  return null;
}

/** Esquece o pedido em curso (depois de terminar ou de ser recusado). */
export function clearPendingLogin() {
  storage()?.removeItem(PENDING_LOGIN_KEY);
}

/**
 * Prepara a autorização. O pedido fica guardado até o código ser trocado: no iPhone, a app costuma
 * recarregar quando se volta do Safari, e um pedido novo deixaria sem efeito o código já mostrado.
 */
export async function startLogin() {
  let verifier = pendingVerifier();
  if (!verifier) {
    verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    storage()?.setItem(PENDING_LOGIN_KEY, JSON.stringify({ verifier, createdAt: Date.now() }));
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    client_id: DROPBOX_APP_KEY, response_type: 'code', token_access_type: 'offline',
    code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: 'S256',
  });
  return { verifier, url: `https://www.dropbox.com/oauth2/authorize?${query}` };
}

async function request(url, options) {
  try { return await fetch(url, { ...options, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }); } catch {
    throw new DropboxError('Sem ligação ao Dropbox.');
  }
}

async function requestToken(fields) {
  const response = await request('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST', body: new URLSearchParams({ client_id: DROPBOX_APP_KEY, ...fields }),
  });
  if (response.status === 400 || response.status === 401) {
    throw new DropboxError('O Dropbox recusou a ligação. Volte a ligar a conta.', true);
  }
  if (!response.ok) throw new DropboxError('O Dropbox não respondeu. Tente novamente.');
  return response.json();
}

/** Troca o código colado pelo utilizador por uma autorização duradoura. */
export async function finishLogin(code, verifier) {
  const response = await request('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: DROPBOX_APP_KEY, grant_type: 'authorization_code', code: code.trim(), code_verifier: verifier,
    }),
  });
  if (response.status === 400) {
    const reason = await response.json().catch(() => ({}));
    clearPendingLogin();
    if (reason.error === 'invalid_grant') {
      throw new DropboxError('O código não serve: já foi usado ou é de outro pedido. Carregue em Voltar e peça um código novo.');
    }
    throw new DropboxError(`O Dropbox recusou o código (${String(reason.error ?? 'erro desconhecido').slice(0, 40)}). Carregue em Voltar e tente de novo.`);
  }
  if (!response.ok) throw new DropboxError('O Dropbox não respondeu. Tente novamente.');
  const token = await response.json();
  if (typeof token.refresh_token !== 'string') throw new DropboxError('O Dropbox não devolveu uma autorização duradoura.');
  clearPendingLogin();
  return token.refresh_token;
}

/** Acesso à pasta da app numa conta Dropbox. */
export class DropboxFolder {
  #refreshToken;
  #accessToken = null;
  #expiresAt = 0;

  constructor(refreshToken) {
    this.#refreshToken = refreshToken;
  }

  /** Ficheiros da pasta: nome e revisão (muda sempre que o ficheiro muda). */
  async list() {
    const files = [];
    let page = await this.#rpc('files/list_folder', { path: '' });
    for (;;) {
      for (const item of page.entries) if (item['.tag'] === 'file') files.push({ name: item.name, rev: item.rev });
      if (!page.has_more) return files;
      page = await this.#rpc('files/list_folder/continue', { cursor: page.cursor });
    }
  }

  async download(name) {
    const response = await this.#call('https://content.dropboxapi.com/2/files/download', {
      headers: { 'Dropbox-API-Arg': headerJson({ path: `/${name}` }) },
    });
    return response.text();
  }

  /** Substitui o ficheiro deste iPhone. */
  async upload(name, text) {
    await this.#call('https://content.dropboxapi.com/2/files/upload', {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': headerJson({ path: `/${name}`, mode: 'overwrite', mute: true }),
      },
      body: text,
    });
  }

  /** Anula a autorização deste iPhone. */
  async revoke() {
    await this.#call('https://api.dropboxapi.com/2/auth/token/revoke', {});
  }

  async #rpc(path, argument) {
    const response = await this.#call(`https://api.dropboxapi.com/2/${path}`, {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(argument),
    });
    return response.json();
  }

  async #call(url, { headers = {}, body }, isRetry = false) {
    if (Date.now() > this.#expiresAt - 60_000) {
      const token = await requestToken({ grant_type: 'refresh_token', refresh_token: this.#refreshToken });
      this.#accessToken = token.access_token;
      this.#expiresAt = Date.now() + token.expires_in * 1000;
    }
    const response = await request(url, {
      method: 'POST', headers: { ...headers, Authorization: `Bearer ${this.#accessToken}` }, body,
    });
    if (response.status === 401) {
      // A autorização temporária pode ter expirado antes do previsto: tenta uma vez com uma nova.
      this.#expiresAt = 0;
      if (!isRetry) return this.#call(url, { headers, body }, true);
      throw new DropboxError('A ligação ao Dropbox expirou. Volte a ligar a conta.', true);
    }
    if (!response.ok) throw new DropboxError(`O Dropbox devolveu um erro (${response.status}). Tente novamente.`);
    return response;
  }
}
