/**
 * Permite abrir a app sem internet. Só guarda os ficheiros da própria app, nunca dados nem
 * respostas do Dropbox. Mudar `CACHE` em cada versão: é isso que faz o iPhone atualizar-se.
 */
const CACHE = 'financas-0.2';
const FILES = [
  './', 'style.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/chevron.svg',
  ...['app', 'book', 'config', 'database', 'dom', 'dropbox', 'entry-form', 'format', 'ledger', 'limits', 'records',
    'recurring', 'screens', 'setup', 'summary', 'vault'].map((name) => `js/${name}.js`),
];

self.addEventListener('install', (event) => {
  // `reload` ignora a cache do navegador, para não misturar ficheiros de duas versões.
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) =>
    Promise.all(names.filter((name) => name.startsWith('financas-') && name !== CACHE).map((name) => caches.delete(name)))));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE)
    .then((cache) => cache.match(request, { ignoreSearch: true }))
    .then((saved) => saved ?? fetch(request)));
});
