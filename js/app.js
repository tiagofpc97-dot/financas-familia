/** Arranque, navegação e ligação entre os ecrãs e o estado. */
import { APP_VERSION } from './config.js';
import { h, icon } from './dom.js';
import { entryForm } from './entry-form.js';
import { formatTime, lisbonDate } from './format.js';
import { Ledger } from './ledger.js';
import { dashboard, entriesScreen } from './screens.js';
import { actionButton, filePicker, setupPanel } from './setup.js';

/** Voltar à app depois deste tempo conta como abri-la de novo. */
const REOPEN_AFTER = 10 * 60_000;

const root = document.getElementById('app');
const sheet = document.getElementById('sheet');
const today = lisbonDate(Date.now() / 1000);
const view = { tab: 'painel', year: today.year, month: today.month, search: '', kind: '' };
const ledger = new Ledger(() => render());

/** No modo iCloud, é preciso carregar o ficheiro antes de usar a app. */
let mustLoad = false;
let hiddenAt = null;

// MARK: Folha (formulários)

function openSheet(content) {
  sheet.replaceChildren(content);
  if (!sheet.open) sheet.showModal();
}
function closeSheet() {
  sheet.close();
  sheet.replaceChildren();
  render();
}
const openEntry = (entry) => openSheet(entryForm(ledger, entry, closeSheet));

// MARK: iCloud

/** Abre a folha de partilha do iPhone para guardar o ficheiro no iCloud Drive. */
async function saveToICloud() {
  const { file, changes } = ledger.exportFile();
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (error) {
      if (error.name === 'AbortError') return;
      throw new Error('Não foi possível guardar o ficheiro. Tente novamente.');
    }
  } else {
    const url = URL.createObjectURL(file);
    h('a', { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  await ledger.confirmExport(changes);
}

async function loadFromICloud(files) {
  try {
    await ledger.loadFiles(files);
    mustLoad = false;
  } catch (error) { ledger.notice = error.message; }
  render();
}

function loadScreen() {
  return [h('div', { class: 'welcome stack' },
    h('h1', {}, 'Carregar os dados'),
    h('p', {}, 'Escolha no iCloud Drive o ficheiro “cofre-….json” do seu Mac, para ver os dados mais recentes.'),
    noticeBanner(),
    filePicker('Escolher ficheiro', loadFromICloud),
    !navigator.onLine && h('button', { type: 'button', class: 'button outline', onclick: () => { mustLoad = false; render(); } },
      'Estou sem internet: continuar com os dados deste iPhone'))];
}

// MARK: Avisos

function noticeBanner() {
  return ledger.notice && h('div', { class: 'banner', role: 'alert' }, h('p', {}, ledger.notice),
    h('button', { type: 'button', class: 'link', onclick: () => { ledger.notice = null; render(); } }, 'Fechar'));
}

function pendingBanner() {
  if (!ledger.isReady || ledger.pending.size === 0) return null;
  return h('div', { class: 'banner' },
    h('p', {}, 'Tem alterações que o Mac ainda não recebeu. Guarde-as na pasta do cofre e, se for perguntado, escolha “Substituir”.'),
    actionButton('Guardar no iCloud', saveToICloud));
}

// MARK: Definições

function settings() {
  const forget = async () => {
    const warning = ledger.pending.size > 0 ? ' ATENÇÃO: há alterações que ainda não foram enviadas e vão perder-se.' : '';
    if (!confirm(`Apagar a chave e os dados deste iPhone? O cofre não é alterado.${warning}`)) return;
    await ledger.forget();
    location.reload();
  };
  return [
    h('header', {}, h('h1', {}, 'Definições')),
    h('section', { class: 'card stack' },
      h('h2', {}, 'Onde estão os dados'),
      h('p', {}, 'iCloud Drive: carregar ao abrir e guardar depois de registar movimentos.'),
      h('p', { class: 'muted' }, status()),
      filePicker('Carregar do iCloud', loadFromICloud),
      actionButton('Guardar no iCloud', saveToICloud, 'outline'),
      h('button', { type: 'button', class: 'button outline', onclick: () => openSheet(h('div', { class: 'stack' },
        setupPanel(ledger, closeSheet), h('button', { type: 'button', class: 'button outline', onclick: closeSheet }, 'Cancelar'))) },
      'Mudar de cofre')),
    h('section', { class: 'card stack' },
      h('h2', {}, 'Segurança'),
      h('p', {}, 'Os dados estão cifrados neste iPhone e no cofre. Quem tiver o iPhone desbloqueado consegue vê-los.'),
      actionButton('Apagar dados deste iPhone', forget, 'danger')),
    h('p', { class: 'muted center' }, `Finanças Família ${APP_VERSION}`),
  ];
}

function status() {
  const when = ledger.lastSync ? `Carregado às ${formatTime(ledger.lastSync)}` : 'Ainda não carregado';
  return ledger.pending.size > 0 ? `${when} · ${ledger.pending.size} alteração(ões) por guardar` : when;
}

// MARK: Desenho

function welcome() {
  const needsInstall = navigator.standalone === false;
  return [h('div', { class: 'welcome stack' },
    h('img', { src: 'icons/icon-180.png', alt: '', width: 72, height: 72 }),
    h('h1', {}, 'Finanças Família'),
    needsInstall && h('div', { class: 'banner' }, h('p', {},
      'Primeiro, toque em Partilhar e em “Adicionar ao ecrã principal”. Depois abra a app pelo ícone e configure-a lá: os dados do Safari não passam para a app.')),
    setupPanel(ledger, render))];
}

function tabs() {
  const tab = (name, label) => h('button', {
    type: 'button', 'aria-current': view.tab === name ? 'page' : null,
    onclick: () => { view.tab = name; render(); scrollTo(0, 0); },
  }, icon(name), h('span', {}, label));
  return h('nav', { 'aria-label': 'Secções' },
    tab('painel', 'Painel'), tab('movimentos', 'Movimentos'),
    h('button', { type: 'button', class: 'add', 'aria-label': 'Novo movimento', onclick: () => openEntry(null) }, icon('mais')),
    tab('definicoes', 'Definições'));
}

function render() {
  if (!ledger.isReady) {
    // Não redesenhar a meio da configuração, para não perder o que foi escrito.
    if (!root.querySelector('.welcome')) root.replaceChildren(...welcome());
    return;
  }
  if (mustLoad) { root.replaceChildren(...loadScreen()); return; }
  // Uma sincronização não pode fechar o teclado de quem está a pesquisar.
  if (document.activeElement?.type === 'search' && view.tab === 'movimentos' && root.querySelector('input[type=search]')) return;

  const screens = {
    painel: () => dashboard(ledger, view, render, openEntry),
    movimentos: () => entriesScreen(ledger, view, render, openEntry),
    definicoes: settings,
  };
  root.replaceChildren(h('main', {}, noticeBanner(), pendingBanner(), ...screens[view.tab]()), tabs());
}

// MARK: Arranque

async function start() {
  // Uma página alheia não pode mostrar a app dentro dela para enganar o utilizador.
  if (window.top !== window.self) throw new Error('Esta app não pode ser aberta dentro de outra página.');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.storage?.persist?.().catch(() => {});

  await ledger.start();
  mustLoad = ledger.isReady;
  render();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (ledger.isReady && hiddenAt && Date.now() - hiddenAt > REOPEN_AFTER && !sheet.open) {
      mustLoad = true;
      render();
    }
  });
}

// Se os dados guardados neste iPhone estiverem estragados, a app não fica bloqueada para sempre:
// pode apagá-los e voltar a carregar o cofre do iCloud.
start().catch((error) => root.replaceChildren(h('div', { class: 'welcome stack' },
  h('h1', {}, 'Não foi possível abrir'), h('p', {}, error.message),
  window.top === window.self && h('button', {
    type: 'button', class: 'button danger',
    onclick: async () => {
      if (!confirm('Apagar os dados deste iPhone? O cofre no iCloud não é alterado, mas as alterações que ainda não foram guardadas lá perdem-se.')) return;
      await ledger.forget();
      location.reload();
    },
  }, 'Apagar dados deste iPhone e recomeçar'))));
