/** Arranque, navegação e ligação entre os ecrãs e o estado. */
import { APP_VERSION } from './config.js';
import { field, h, icon } from './dom.js';
import { entryForm } from './entry-form.js';
import { formatTime, lisbonDate } from './format.js';
import { Ledger } from './ledger.js';
import { AppLock, LOCK_MIN_LENGTH } from './lock.js';
import { analysisScreen, dashboard, entriesScreen } from './screens.js';
import { actionButton, filePicker, setupPanel } from './setup.js';

/** Voltar à app depois deste tempo conta como abri-la de novo. */
const REOPEN_AFTER = 10 * 60_000;
/** Com palavra-passe, voltar à app depois deste tempo pede-a de novo. */
const RELOCK_AFTER = 30_000;

const root = document.getElementById('app');
const sheet = document.getElementById('sheet');
const today = lisbonDate(Date.now() / 1000);
const view = { tab: 'painel', year: today.year, month: today.month, search: '', kind: '', category: '', subcategory: '',
  analysisKind: 'expense', analysisCategory: '', otherYear: null, expanded: new Set() };
const ledger = new Ledger(() => render());
const appLock = new AppLock();

/** No modo iCloud, é preciso carregar o ficheiro antes de usar a app. */
let mustLoad = false;
let hiddenAt = null;
/** A app está escondida atrás da palavra-passe. */
let locked = false;
/** Os cofres já foram lidos (só depois de desbloquear). */
let started = false;
/** O utilizador está a juntar outro cofre a partir da lista. */
let addingVault = false;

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

// MARK: Cofres

/** Fecha o cofre aberto e mostra a lista de cofres. */
function switchVault() {
  ledger.close();
  mustLoad = false;
  addingVault = false;
  view.tab = 'painel';
  render();
}

async function openVault(id) {
  try {
    await ledger.open(id);
    mustLoad = true;
  } catch (error) { alert(error.message); }
  render();
}

/** Lista de cofres deste iPhone. */
function chooser() {
  const row = (vault) => h('div', { class: 'vault-row' },
    h('button', { type: 'button', class: 'choice', onclick: () => openVault(vault.id) },
      h('strong', {}, vault.name), h('span', {}, 'Abrir')),
    h('div', { class: 'vault-actions' },
      h('button', { type: 'button', class: 'link', onclick: async () => {
        const name = prompt('Nome do cofre (só neste iPhone)', vault.name);
        if (name !== null) { try { await ledger.rename(vault.id, name); } catch (error) { alert(error.message); } }
      } }, 'Mudar o nome'),
      h('button', { type: 'button', class: 'link danger', onclick: async () => {
        if (!confirm(`Retirar “${vault.name}” deste iPhone? O cofre no iCloud não é alterado, mas as alterações deste iPhone que ainda não foram guardadas lá perdem-se.`)) return;
        await ledger.remove(vault.id);
        render();
      } }, 'Retirar')));
  return [h('div', { class: 'welcome stack chooser' },
    h('h1', {}, 'Que cofre quer abrir?'),
    h('p', { class: 'muted' }, 'Cada cofre tem os seus dados e a sua palavra-passe. Pode mudar de cofre nas Definições.'),
    ...ledger.vaults.map(row),
    h('button', { type: 'button', class: 'button outline', onclick: () => { addingVault = true; render(); } }, 'Juntar outro cofre'))];
}

// MARK: Palavra-passe da app

function lockScreen() {
  const password = h('input', { type: 'password', autocomplete: 'current-password' });
  const message = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { type: 'submit', class: 'button primary' }, 'Desbloquear');
  const form = h('form', {
    class: 'welcome stack lock',
    onsubmit: async (event) => {
      event.preventDefault();
      button.disabled = true;
      message.textContent = '';
      const result = await appLock.unlock(password.value);
      password.value = '';
      button.disabled = false;
      if (result === true) {
        locked = false;
        if (!started) await startLedger();
        render();
      } else {
        message.textContent = typeof result === 'number'
          ? `Demasiadas tentativas erradas. Tente novamente dentro de ${result} segundos.`
          : 'Palavra-passe errada.';
        password.focus();
      }
    },
  },
  h('h1', {}, 'Finanças Família está bloqueada'),
  field('Palavra-passe da app', password), button, message);
  setTimeout(() => password.focus());
  return form;
}

/** Folha para criar, mudar ou retirar a palavra-passe da app. */
function lockSheet(mode) {
  const current = h('input', { type: 'password', autocomplete: 'current-password' });
  const password = h('input', { type: 'password', autocomplete: 'new-password' });
  const confirmation = h('input', { type: 'password', autocomplete: 'new-password' });
  const titles = { create: 'Criar palavra-passe da app', change: 'Mudar palavra-passe da app', remove: 'Retirar palavra-passe da app' };
  const action = {
    create: () => appLock.set('', password.value, confirmation.value),
    change: () => appLock.set(current.value, password.value, confirmation.value),
    remove: () => appLock.remove(current.value),
  }[mode];
  return h('div', { class: 'stack' },
    h('h2', {}, titles[mode]),
    mode !== 'create' && field('Palavra-passe atual', current),
    mode !== 'remove' && field(`Palavra-passe nova (mínimo ${LOCK_MIN_LENGTH} caracteres)`, password),
    mode !== 'remove' && field('Repetir palavra-passe nova', confirmation),
    mode !== 'remove' && h('p', { class: 'muted' },
      'É só deste iPhone e não é a palavra-passe do cofre. Se a esquecer, é preciso apagar a app do ecrã principal e voltar a juntar os cofres.'),
    actionButton(mode === 'remove' ? 'Retirar' : 'Guardar', async () => { await action(); closeSheet(); }),
    h('button', { type: 'button', class: 'button outline', onclick: closeSheet }, 'Cancelar'));
}

function lockNow() {
  if (!appLock.enabled) return;
  locked = true;
  if (sheet.open) { sheet.close(); sheet.replaceChildren(); }
  render();
}

// MARK: Definições

function settings() {
  const removeVault = async () => {
    const warning = ledger.pending.size > 0 ? ' ATENÇÃO: há alterações que ainda não foram enviadas e vão perder-se.' : '';
    if (!confirm(`Retirar este cofre do iPhone (chave e dados)? O cofre no iCloud não é alterado.${warning}`)) return;
    await ledger.remove(ledger.activeId);
    switchVault();
  };
  return [
    h('header', {}, h('h1', {}, 'Definições')),
    h('section', { class: 'card stack' },
      h('h2', {}, `Cofre: ${ledger.activeVault?.name ?? ''}`),
      h('p', {}, 'iCloud Drive: carregar ao abrir e guardar depois de registar movimentos.'),
      h('p', { class: 'muted' }, status()),
      filePicker('Carregar do iCloud', loadFromICloud),
      actionButton('Guardar no iCloud', saveToICloud, 'outline'),
      h('button', { type: 'button', class: 'button outline', onclick: switchVault }, 'Mudar de cofre')),
    h('section', { class: 'card stack' },
      h('h2', {}, 'Palavra-passe da app'),
      h('p', {}, appLock.enabled
        ? 'A app pede a palavra-passe ao abrir e quando volta a ela depois de 30 segundos.'
        : 'Sem palavra-passe, quem tiver o iPhone desbloqueado consegue abrir a app.'),
      ...(appLock.enabled
        ? [h('button', { type: 'button', class: 'button primary', onclick: lockNow }, 'Bloquear agora'),
          h('button', { type: 'button', class: 'button outline', onclick: () => openSheet(lockSheet('change')) }, 'Mudar'),
          h('button', { type: 'button', class: 'button outline', onclick: () => openSheet(lockSheet('remove')) }, 'Retirar')]
        : [h('button', { type: 'button', class: 'button primary', onclick: () => openSheet(lockSheet('create')) }, 'Criar palavra-passe')])),
    h('section', { class: 'card stack' },
      h('h2', {}, 'Segurança'),
      h('p', {}, 'Os dados estão cifrados neste iPhone e no cofre. A palavra-passe da app não cifra nada: é uma barreira para quem pegue no iPhone desbloqueado.'),
      actionButton('Retirar este cofre do iPhone', removeVault, 'danger')),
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
  const done = () => { addingVault = false; mustLoad = false; render(); };
  return [h('div', { class: 'welcome stack' },
    h('img', { src: 'icons/icon-180.png', alt: '', width: 72, height: 72 }),
    h('h1', {}, 'Finanças Família'),
    needsInstall && h('div', { class: 'banner' }, h('p', {},
      'Primeiro, toque em Partilhar e em “Adicionar ao ecrã principal”. Depois abra a app pelo ícone e configure-a lá: os dados do Safari não passam para a app.')),
    setupPanel(ledger, done),
    ledger.vaults.length > 0 && h('button', { type: 'button', class: 'link', onclick: () => { addingVault = false; render(); } },
      'Voltar à lista de cofres'))];
}

function tabs() {
  const tab = (name, label) => h('button', {
    type: 'button', 'aria-current': view.tab === name ? 'page' : null,
    onclick: () => { view.tab = name; render(); scrollTo(0, 0); },
  }, icon(name), h('span', {}, label));
  return h('nav', { 'aria-label': 'Secções' },
    tab('painel', 'Painel'), tab('movimentos', 'Movimentos'),
    h('button', { type: 'button', class: 'add', 'aria-label': 'Novo movimento', onclick: () => openEntry(null) }, icon('mais')),
    tab('analise', 'Análise'), tab('definicoes', 'Definições'));
}

function render() {
  if (locked) {
    if (!root.querySelector('.lock')) root.replaceChildren(lockScreen());
    return;
  }
  if (!ledger.isReady) {
    if (ledger.vaults.length > 0 && !addingVault) { root.replaceChildren(...chooser()); return; }
    // Não redesenhar a meio da configuração, para não perder o que foi escrito.
    if (!root.querySelector('.welcome:not(.chooser):not(.lock)')) root.replaceChildren(...welcome());
    return;
  }
  if (mustLoad) { root.replaceChildren(...loadScreen()); return; }
  // Uma sincronização não pode fechar o teclado de quem está a pesquisar.
  if (document.activeElement?.type === 'search' && view.tab === 'movimentos' && root.querySelector('input[type=search]')) return;

  const screens = {
    painel: () => dashboard(ledger, view, render, openEntry),
    movimentos: () => entriesScreen(ledger, view, render, openEntry),
    analise: () => analysisScreen(ledger, view, render),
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

  await appLock.load();
  locked = appLock.enabled;
  // Com palavra-passe, os cofres só são abertos depois de a escrever.
  if (!locked) await startLedger();
  render();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    if (appLock.enabled && away > RELOCK_AFTER) { lockNow(); return; }
    if (ledger.isReady && away > REOPEN_AFTER && !sheet.open) {
      mustLoad = true;
      render();
    }
  });
}

/** Lê os cofres deste iPhone e abre o único, se só houver um. */
async function startLedger() {
  started = true;
  await ledger.start();
  mustLoad = ledger.isReady;
}

// Se os dados guardados neste iPhone estiverem estragados, a app não fica bloqueada para sempre:
// pode apagá-los e voltar a carregar o cofre do iCloud.
start().catch((error) => root.replaceChildren(h('div', { class: 'welcome stack' },
  h('h1', {}, 'Não foi possível abrir'), h('p', {}, error.message),
  window.top === window.self && h('button', {
    type: 'button', class: 'button danger',
    onclick: async () => {
      if (!confirm('Apagar todos os cofres e dados deste iPhone (e a palavra-passe da app)? Os cofres no iCloud não são alterados, mas as alterações que ainda não foram guardadas lá perdem-se.')) return;
      await ledger.forget();
      location.reload();
    },
  }, 'Apagar dados deste iPhone e recomeçar'))));
