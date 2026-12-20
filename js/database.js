/**
 * Armazenamento local do iPhone (IndexedDB): um dicionário simples.
 * Os movimentos só são guardados cifrados; a chave é guardada como `CryptoKey` não extraível.
 */
const NAME = 'financas-familia';
const STORE = 'valores';

let connection;

function open() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return connection;
}

/** Lê vários valores de uma vez. */
export async function load(...keys) {
  const store = (await open()).transaction(STORE).objectStore(STORE);
  const read = (key) => new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await read(key)])));
}

/** Grava vários valores numa só transação: ou ficam todos, ou nenhum. */
export async function save(values) {
  const transaction = (await open()).transaction(STORE, 'readwrite');
  for (const [key, value] of Object.entries(values)) transaction.objectStore(STORE).put(value, key);
  await finished(transaction);
}

/** Apaga alguns valores. */
export async function remove(keys) {
  const transaction = (await open()).transaction(STORE, 'readwrite');
  for (const key of keys) transaction.objectStore(STORE).delete(key);
  await finished(transaction);
}

/** Apaga tudo o que está guardado neste iPhone. */
export async function clear() {
  const transaction = (await open()).transaction(STORE, 'readwrite');
  transaction.objectStore(STORE).clear();
  await finished(transaction);
}

const finished = (transaction) => new Promise((resolve, reject) => {
  transaction.oncomplete = resolve;
  transaction.onerror = () => reject(transaction.error);
  transaction.onabort = () => reject(transaction.error);
});
