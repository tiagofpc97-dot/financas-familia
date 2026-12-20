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
import { changedAt, innerHeader, openData, parseVaultFile, sealFile, unlock, VaultError, vaultFileName } from './vault.js';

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
    const { key, header: opener } = await unlockAny(parsed, passphrase);
    const opened = await this.#openAll(parsed, key, opener);
    if (opened.rejected === parsed.length) throw new VaultError('O ficheiro do cofre está danificado ou foi alterado.');
    const { book: theirs } = opened;
    const header = opened.header;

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
    const adopted = opened.header !== this.#header;
    const rejected = opened.rejected + unreadable;
    if (parsed.length === 0 || opened.rejected === parsed.length) {
      throw new VaultError('O ficheiro está danificado ou é de outro cofre. Para mudar de cofre, use as Definições.');
    }
    await this.#exclusive(async () => {
      mergeInto(this.book, theirs);
      // A palavra-passe mudou noutro dispositivo: este passa a usar o cabeçalho novo.
      if (adopted) this.#header = opened.header;
      // O que o ficheiro do Mac ainda não tem continua por guardar.
      this.pending = missingIn(theirs, this.book);
      this.lastSync = Date.now();
      await this.#generateRecurring();
      await this.#persist(adopted ? { lastSync: this.lastSync, header: this.#header } : { lastSync: this.lastSync });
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

  /**
   * Decifra vários ficheiros. Os que não abrem com a chave são de outro cofre ou foram alterados:
   * são contados, sem impedir a leitura dos outros.
   *
   * Devolve também o cabeçalho mais recente encontrado dentro da parte cifrada (ou `current`, se
   * nenhum for mais recente: os ficheiros antigos não têm essa cópia).
   */
  async #openAll(parsed, key, current) {
    const book = emptyBook();
    let rejected = 0;
    let header = current;
    for (const file of parsed) {
      try {
        const decoded = decodeBook(await openData(key, file.data));
        mergeInto(book, decoded.book);
        const inner = innerHeader(decoded.header);
        if (inner && changedAt(inner) > changedAt(header)) header = inner;
      } catch { rejected += 1; }
    }
    return { book, rejected, header };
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
    this.#sealed = await sealFile(this.#key, this.#header, encodeBook(this.book, this.#header));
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

/**
 * Abre a chave com a palavra-passe e devolve-a com o cabeçalho que a abriu, experimentando os cabeçalhos dos ficheiros escolhidos, do mais
 * recente para o mais antigo (depois de uma mudança de palavra-passe, os ficheiros antigos ainda
 * têm o cabeçalho anterior).
 */
async function unlockAny(parsed, passphrase) {
  const headers = [];
  for (const { header } of parsed) {
    if (!headers.some((known) => known.sal === header.sal && known.chaveProtegida === header.chaveProtegida)) headers.push(header);
  }
  headers.sort((a, b) => changedAt(b) - changedAt(a));
  let lastError = new VaultError('A palavra-passe não abre este cofre.');
  for (const header of headers.slice(0, 5)) {
    try { return { key: await unlock(header, passphrase), header }; } catch (error) { lastError = error; }
  }
  throw lastError;
}
