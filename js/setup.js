/** Ecrãs de ligação: ficheiro do cofre no iCloud Drive e palavra-passe. */
import { field, h } from './dom.js';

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

/**
 * Conteúdo da configuração. Serve para a primeira utilização e para mudar de cofre.
 *
 * @param ledger estado da app
 * @param onDone chamado quando o cofre fica aberto
 */
export function setupPanel(ledger, onDone) {
  const body = h('div', { class: 'stack' });
  const show = (...content) => body.replaceChildren(...content);

  const askPassphrase = (files) => {
    const passphrase = h('input', { type: 'password', autocomplete: 'current-password' });
    const name = h('input', { type: 'text', maxlength: 80, value: ledger.vaults.length === 0 ? 'Cofre da família' : '' });
    show(
      h('h2', {}, 'Palavra-passe da família'),
      h('p', {}, 'É a que foi escolhida no Mac ao criar o cofre. Só é pedida uma vez neste iPhone.'),
      field('Palavra-passe', passphrase),
      field('Nome do cofre (só neste iPhone)', name),
      actionButton('Abrir cofre', async () => {
        await ledger.connect(files, passphrase.value, name.value);
        onDone();
      }),
      h('button', { type: 'button', class: 'link', onclick: chooseFile }, 'Voltar'),
    );
    passphrase.focus();
  };

  const chooseFile = () => show(
    h('h2', {}, 'Carregar do iCloud Drive'),
    h('p', {}, 'Escolha um ficheiro “cofre-….json” da pasta do cofre. Se houver vários, pode escolher todos.'),
    filePicker('Escolher ficheiro', askPassphrase),
  );
  chooseFile();
  return body;
}
