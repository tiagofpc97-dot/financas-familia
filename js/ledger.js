/**
 * Estado da app e troca de ficheiros com o iCloud Drive. Equivale ao `LedgerViewModel` do Mac.
 *
 * Regras de segurança dos dados:
 * - este iPhone só escreve no seu ficheiro, `cofre-ios-<id>.json`, sempre com tudo o que conhece;
 * - cada alteração é gravada, cifrada, no iPhone antes de ser guardada no iCloud Drive;
 * - `pending` guarda o que os outros dispositivos ainda não têm, até o ficheiro ser guardado.
 */
import * as database from './database.js';
import { active, decodeBook, emptyBook, encodeBook, mergeInto, missingIn, put } from './book.js';
import { missingEntries } from './recurring.js';
import { sanitize } from './records.js';
import { isVaultFileName, openData, parseVaultFile, sameVault, sealFile, unlock, VaultError, vaultFileName } from './vault.js';

export class Ledger {
  /** `null` (por configurar) ou `icloud`. */
  mode = null;
  book = emptyBook();
  /** Alterações por enviar: `coleção|id` para a data de alteração. */
  pending = new Map();
  /** Momento do último carregamento do iCloud, em milissegundos. */
  lastSync = null;
  /** Aviso a mostrar, ou `null`. */
  notice = null;

  #device = null;
  #header = null;
  #key = null;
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
    const saved = await database.load('device', 'mode', 'header', 'key', 'sealed', 'pending', 'lastSync');
    this.#device = saved.device ?? `ios-${crypto.randomUUID().slice(0, 8)}`;
    if (!saved.mode || !saved.key) return;
    this.#key = saved.key;
    this.#header = saved.header;
    this.#sealed = saved.sealed;
    this.book = decodeBook(await openData(this.#key, parseVaultFile(saved.sealed).data)).book;
    this.pending = new Map(saved.pending);
    this.#sealedChanges = new Map(saved.pending);
    this.lastSync = saved.lastSync ?? null;
    this.mode = 'icloud';
  }

  /**
   * Configura o iPhone com os ficheiros de um cofre, ou muda de cofre.
   * Os dados que já cá estiverem juntam-se aos do cofre e ficam por guardar.
   *
   * @param {{name: string, text: string}[]} files
   */
  async connect(files, passphrase) {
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
      this.mode = 'icloud';
      this.lastSync = Date.now();
      await this.#generateRecurring();
      await this.#persist({ device: this.#device, mode: 'icloud', header, key });
    });
  }

  /** Apaga a chave e os dados deste iPhone. Não altera o cofre. */
  async forget() {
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
  }

  /** Elimina um registo. A eliminação propaga-se aos outros dispositivos. */
  async deleteRecord(collection, id) {
    const record = this.book[collection].get(id);
    if (record) await this.saveRecord(collection, { ...record, isDeleted: true });
  }

  // MARK: iCloud (manual)

  /** Junta os ficheiros do cofre escolhidos pelo utilizador. */
  async loadFiles(files) {
    // Um ficheiro estragado não impede a leitura dos outros: é só contado e avisado.
    const parsed = [];
    let unreadable = 0;
    for (const file of files) {
      try { parsed.push(parseVaultFile(file.text)); } catch { unreadable += 1; }
    }
    const opened = await this.#openAll(parsed, this.#key, this.#header);
    const theirs = opened.book;
    const rejected = opened.rejected + unreadable;
    if (parsed.length === 0 || opened.rejected === parsed.length) {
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

  /** Retira das pendências só o que não voltou a mudar depois de guardado. */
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

