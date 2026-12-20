/**
 * Estado da app e sincronização. Equivale ao `LedgerViewModel` do Mac.
 *
 * Regras de segurança dos dados:
 * - este iPhone só escreve no seu ficheiro, `cofre-ios-<id>.json`, sempre com tudo o que conhece;
 * - cada alteração é gravada, cifrada, no iPhone antes de ser enviada;
 * - `pending` guarda o que os outros dispositivos ainda não têm, até haver confirmação do envio.
 */
import * as database from './database.js';
import { active, decodeBook, emptyBook, encodeBook, mergeInto, missingIn, put } from './book.js';
import { DropboxFolder } from './dropbox.js';
import { missingEntries } from './recurring.js';
import { sanitize } from './records.js';
import { isVaultFileName, openData, parseVaultFile, sameVault, sealFile, unlock, VaultError, vaultFileName } from './vault.js';

export class Ledger {
  /** `null` (por configurar), `dropbox` ou `icloud`. */
  mode = null;
  book = emptyBook();
  /** Alterações por enviar: `coleção|id` para a data de alteração. */
  pending = new Map();
  /** Momento da última sincronização com sucesso, em milissegundos. */
  lastSync = null;
  isSyncing = false;
  /** Aviso a mostrar, ou `null`. */
  notice = null;
  /** É preciso voltar a autorizar o Dropbox. */
  needsLogin = false;

  #device = null;
  #header = null;
  #key = null;
  #folder = null;
  /** Revisões dos ficheiros do Dropbox já lidos. */
  #revisions = {};
  /** Ficheiro cifrado pronto a guardar no iCloud. */
  #sealed = null;
  /** Alterações que vão em `#sealed`. Só estas podem ser dadas como enviadas. */
  #sealedChanges = new Map();
  #queue = Promise.resolve();
  #onChange;

  constructor(onChange) {
    this.#onChange = onChange;
  }

  get fileName() { return vaultFileName(this.#device); }
  get isReady() { return this.mode !== null; }
  list(name) { return active(this.book, name); }

  /** Abre o que ficou guardado na sessão anterior. */
  async start() {
    const saved = await database.load('device', 'mode', 'header', 'key', 'sealed', 'pending', 'refreshToken', 'lastSync');
    this.#device = saved.device ?? `ios-${crypto.randomUUID().slice(0, 8)}`;
    if (!saved.mode || !saved.key) return;
    this.#key = saved.key;
    this.#header = saved.header;
    this.#sealed = saved.sealed;
    this.book = decodeBook(await openData(this.#key, parseVaultFile(saved.sealed).data)).book;
    this.pending = new Map(saved.pending);
    this.#sealedChanges = new Map(saved.pending);
    this.lastSync = saved.lastSync ?? null;
    if (saved.refreshToken) this.#folder = new DropboxFolder(saved.refreshToken);
    this.mode = saved.mode;
  }

  /**
   * Configura o iPhone com os ficheiros de um cofre, ou muda de um serviço para o outro.
   * Os dados que já cá estiverem juntam-se aos do cofre e ficam por enviar.
   *
   * @param {'dropbox'|'icloud'} mode
   * @param {{name: string, text: string}[]} files
   */
  async connect(mode, files, passphrase, refreshToken = null) {
    const parsed = files.map((file) => parseVaultFile(file.text));
    if (parsed.length === 0) throw new VaultError('Ainda não há nenhum cofre. Crie-o primeiro na app do Mac, em Definições.');
    const { header } = parsed[0];
    const key = await unlock(header, passphrase);
    const { book: theirs } = await this.#openAll(parsed, key, header);

    const book = emptyBook();
    mergeInto(book, theirs);
    mergeInto(book, this.book);
    await this.#exclusive(async () => {
      this.book = book;
      this.pending = missingIn(theirs, book);
      this.#key = key;
      this.#header = header;
      this.#revisions = {};
      this.#folder = refreshToken ? new DropboxFolder(refreshToken) : null;
      this.mode = mode;
      this.needsLogin = false;
      this.lastSync = Date.now();
      await this.#generateRecurring();
      await this.#persist({ device: this.#device, mode, header, key, refreshToken });
    });
    await this.sync();
  }

  /** Volta a ligar a conta Dropbox, sem mexer nos dados. */
  async reconnect(refreshToken) {
    this.#folder = new DropboxFolder(refreshToken);
    this.needsLogin = false;
    await database.save({ refreshToken });
    await this.sync();
  }

  /** Apaga a chave e os dados deste iPhone. Não altera o cofre. */
  async forget() {
    try { await this.#folder?.revoke(); } catch { /* sem rede: a autorização pode ser retirada em dropbox.com */ }
    await database.clear();
  }

  // MARK: Alterações

  /** Grava um registo novo ou alterado. */
  async saveRecord(collection, record) {
    const clean = sanitize(collection, { isDeleted: false, updatedAt: 0, ...record });
    if (!clean) throw new Error('Dados inválidos. Nada foi gravado.');
    await this.#exclusive(async () => {
      this.#stage(collection, clean);
      await this.#persist();
    });
    this.sync();
  }

  /** Elimina um registo. A eliminação propaga-se aos outros dispositivos. */
  async deleteRecord(collection, id) {
    const record = this.book[collection].get(id);
    if (record) await this.saveRecord(collection, { ...record, isDeleted: true });
  }

  // MARK: Dropbox

  /** Recebe e envia o que houver de novo. No modo iCloud não faz nada. */
  async sync() {
    if (this.mode !== 'dropbox' || !this.#folder || this.isSyncing) return;
    this.isSyncing = true;
    this.#onChange();
    try {
      await this.#receive();
      // Repete se entretanto houver alterações novas. O resto vai na sincronização seguinte.
      for (let round = 0; round < 3 && this.pending.size > 0; round += 1) await this.#send();
      this.lastSync = Date.now();
      this.needsLogin = false;
      await database.save({ lastSync: this.lastSync });
    } catch (error) {
      this.needsLogin = error.needsLogin === true;
      this.notice = error.message;
    } finally {
      this.isSyncing = false;
      this.#onChange();
    }
  }

  async #receive() {
    const changed = (await this.#folder.list()).filter((file) =>
      isVaultFileName(file.name) && file.name !== this.fileName && this.#revisions[file.name] !== file.rev);
    const parsed = [];
    let rejected = 0;
    for (const file of changed) {
      const text = await this.#folder.download(file.name);
      try { parsed.push(parseVaultFile(text)); } catch { rejected += 1; }
    }
    const result = await this.#openAll(parsed, this.#key, this.#header);
    rejected += result.rejected;
    await this.#exclusive(async () => {
      mergeInto(this.book, result.book);
      const created = await this.#generateRecurring();
      if (changed.length > 0 || created > 0) await this.#persist();
    });
    // Só depois de gravado: se a app fechar a meio, os ficheiros voltam a ser lidos.
    for (const file of changed) this.#revisions[file.name] = file.rev;
    this.#warn(rejected);
  }

  async #send() {
    const sent = this.#sealedChanges;
    await this.#folder.upload(this.fileName, this.#sealed);
    await this.#exclusive(() => this.#confirm(sent));
  }

  // MARK: iCloud (manual)

  /** Junta os ficheiros do cofre escolhidos pelo utilizador. */
  async loadFiles(files) {
    const parsed = files.map((file) => parseVaultFile(file.text));
    const { book: theirs, rejected } = await this.#openAll(parsed, this.#key, this.#header);
    if (parsed.length === 0 || rejected === parsed.length) {
      throw new VaultError('O ficheiro está danificado ou é de outro cofre. Para mudar de cofre, use as Definições.');
    }
    await this.#exclusive(async () => {
      mergeInto(this.book, theirs);
      // O que o ficheiro do Mac ainda não tem continua por guardar.
      this.pending = missingIn(theirs, this.book);
      this.lastSync = Date.now();
      await this.#generateRecurring();
      await this.#persist({ lastSync: this.lastSync });
    });
    this.#warn(rejected);
    this.#onChange();
  }

  /** Ficheiro a guardar no iCloud Drive e as alterações que leva. Já está cifrado. */
  exportFile() {
    return {
      file: new File([this.#sealed], this.fileName, { type: 'application/json' }),
      changes: this.#sealedChanges,
    };
  }

  /** Marca como guardadas as alterações que foram no ficheiro. */
  async confirmExport(changes) {
    await this.#exclusive(() => this.#confirm(changes));
    this.#onChange();
  }

  // MARK: Privados

  #warn(rejected) {
    if (rejected > 0) this.notice = `Por segurança, ${rejected} ficheiro(s) do cofre não foram lidos (alterados ou de outro cofre).`;
  }

  /** Decifra vários ficheiros. Os que não abrem são contados, sem impedir a leitura dos outros. */
  async #openAll(parsed, key, header) {
    const book = emptyBook();
    let rejected = 0;
    for (const file of parsed) {
      try {
        if (!sameVault(file.header, header)) throw new VaultError();
        mergeInto(book, decodeBook(await openData(key, file.data)).book);
      } catch { rejected += 1; }
    }
    return { book, rejected };
  }

  #stage(collection, record) {
    const saved = put(this.book, collection, record);
    this.pending.set(`${collection}|${saved.id}`, saved.updatedAt);
  }

  /** Cria os recorrentes em falta. Só depois de receber dados, para não usar regras já eliminadas. */
  async #generateRecurring() {
    const missing = await missingEntries(this.list('recorrentes'), this.book.dispositivo);
    for (const entry of missing) this.#stage('dispositivo', entry);
    return missing.length;
  }

  /** Retira das pendências só o que não voltou a mudar depois do envio. */
  async #confirm(sent) {
    for (const [id, updatedAt] of sent) if (this.pending.get(id) === updatedAt) this.pending.delete(id);
    await database.save({ pending: [...this.pending] });
  }

  async #persist(extra = {}) {
    const changes = new Map(this.pending);
    this.#sealed = await sealFile(this.#key, this.#header, encodeBook(this.book));
    this.#sealedChanges = changes;
    await database.save({ sealed: this.#sealed, pending: [...this.pending], ...extra });
    this.#onChange();
  }

  /** Uma alteração de cada vez, para nunca gravar um estado a meio. */
  #exclusive(work) {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }
}

