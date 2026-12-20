/** Ecrãs de ligação: escolha do serviço, Dropbox, ficheiro do iCloud e palavra-passe. */
import { DROPBOX_APP_KEY } from './config.js';
import { field, h } from './dom.js';
import { DropboxFolder, finishLogin, startLogin } from './dropbox.js';
import { isVaultFileName } from './vault.js';

/** Pede ficheiros ao utilizador (no iPhone, abre a app Ficheiros) e devolve o conteúdo deles. */
export function filePicker(label, onFiles) {
  const input = h('input', {
    type: 'file', multiple: true, class: 'visually-hidden',
    onchange: async () => {
      const files = await Promise.all([...input.files].map(async (file) => ({ name: file.name, text: await file.text() })));
      input.value = '';
      if (files.length > 0) onFiles(files);
    },
  });
  return h('label', { class: 'button primary' }, label, input);
}

/** Executa uma ação, com o botão desativado enquanto dura e o erro mostrado por baixo. */
export function actionButton(label, action, style = 'primary') {
  const message = h('p', { class: 'error', role: 'alert' });
  const button = h('button', {
    type: 'button', class: `button ${style}`,
    onclick: async () => {
      button.disabled = true;
      message.textContent = '';
      try { await action(); } catch (error) { message.textContent = error.message; }
      button.disabled = false;
    },
  }, label);
  return h('div', { class: 'action' }, button, message);
}

/** Passos para autorizar o Dropbox. Chama `onToken` com a autorização. */
async function dropboxSteps(onToken) {
  const { url, verifier } = await startLogin();
  const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  return [
    h('p', {}, '1. Abra o Dropbox, autorize a app e copie o código que aparece.'),
    h('a', { class: 'button outline', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Abrir o Dropbox'),
    h('p', {}, '2. Volte aqui e cole o código.'),
    field('Código', code),
    actionButton('Ligar', async () => {
      if (!code.value.trim()) throw new Error('Cole primeiro o código.');
      await onToken(await finishLogin(code.value, verifier));
    }),
  ];
}

/**
 * Conteúdo da configuração. Serve para a primeira utilização e para mudar de serviço.
 *
 * @param ledger estado da app
 * @param onDone chamado quando a ligação fica feita
 */
export function setupPanel(ledger, onDone) {
  const body = h('div', { class: 'stack' });
  const show = (...content) => body.replaceChildren(...content);

  const back = () => h('button', { type: 'button', class: 'link', onclick: chooseService }, 'Voltar');

  const askPassphrase = (mode, files, refreshToken) => {
    const passphrase = h('input', { type: 'password', autocomplete: 'current-password' });
    show(
      h('h2', {}, 'Palavra-passe da família'),
      h('p', {}, 'É a que foi escolhida no Mac ao criar o cofre. Só é pedida uma vez neste iPhone.'),
      field('Palavra-passe', passphrase),
      actionButton('Abrir cofre', async () => {
        await ledger.connect(mode, files, passphrase.value, refreshToken);
        onDone();
      }),
      back(),
    );
    passphrase.focus();
  };

  const chooseDropbox = async () => {
    show(h('h2', {}, 'Ligar ao Dropbox'), ...await dropboxSteps(async (token) => {
      const folder = new DropboxFolder(token);
      const names = (await folder.list()).map((file) => file.name).filter(isVaultFileName);
      if (names.length === 0) throw new Error('A pasta da app no Dropbox ainda não tem um cofre. Crie-o primeiro no Mac, em Definições.');
      const files = [];
      for (const name of names) files.push({ name, text: await folder.download(name) });
      askPassphrase('dropbox', files, token);
    }), back());
  };

  const chooseICloud = () => show(
    h('h2', {}, 'Carregar do iCloud Drive'),
    h('p', {}, 'Escolha um ficheiro “cofre-….json” da pasta do cofre. Se houver vários, pode escolher todos.'),
    filePicker('Escolher ficheiro', (files) => askPassphrase('icloud', files, null)),
    back(),
  );

  const chooseService = () => show(
    h('h2', {}, 'Onde estão os dados?'),
    h('button', { type: 'button', class: 'choice', disabled: !DROPBOX_APP_KEY, onclick: chooseDropbox },
      h('strong', {}, 'Dropbox'),
      h('span', {}, DROPBOX_APP_KEY ? 'Sincroniza sozinho.' : 'Ainda por configurar nesta versão.')),
    h('button', { type: 'button', class: 'choice', onclick: chooseICloud },
      h('strong', {}, 'iCloud Drive'),
      h('span', {}, 'Carrega o ficheiro ao abrir a app e guarda-o depois de registar movimentos.')),
  );
  chooseService();
  return body;
}

/** Painel para voltar a autorizar o Dropbox. */
export function reconnectPanel(ledger, onDone) {
  const body = h('div', { class: 'stack' }, h('h2', {}, 'Voltar a ligar o Dropbox'));
  dropboxSteps(async (token) => { await ledger.reconnect(token); onDone(); })
    .then((steps) => body.append(...steps));
  return body;
}
