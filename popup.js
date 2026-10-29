// Popup del ícono. Sin sesión: login. Con sesión: buscador (palabra + contexto), para lo que no
// se puede seleccionar en una página — algo que oíste, un mensaje en el teléfono, una duda suelta.
// El resultado se pinta con el mismo renderResultInto que el popover (render.js).

const $ = (id) => document.getElementById(id);

// Mismos textos que las pestañas de /ai-dictionary en la webapp (mode_hint: señal, no ruteo).
const MODES = {
  meaning: {word: t('meaningWord'), context: t('meaningContext')},
  expression: {word: t('expressionWord'), context: t('expressionContext')},
};

// Los textos fijos de popup.html: data-i18n (el texto) y data-i18n-title (el title).
document.documentElement.lang = chrome.i18n.getUILanguage();
document.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
document.querySelectorAll('[data-i18n-title]').forEach((el) => (el.title = t(el.dataset.i18nTitle)));

let mode = 'meaning';

// El CSS del resultado vive en render.js (el popover lo mete en su Shadow DOM; aquí, en el head).
const style = document.createElement('style');
style.textContent = CSS;
document.head.appendChild(style);

function status(id, message, kind) {
  $(id).textContent = message;
  $(id).className = `status ${kind || ''}`;
}

function showView(loggedIn) {
  $('login-view').hidden = loggedIn;
  $('search-view').hidden = !loggedIn;
  if (loggedIn) {
    renderLanguages();
    $('word').focus();
  } else {
    $('email').focus();
  }
}

send('config').then(({apiBase, webBase, token}) => {
  $('apiBase').value = apiBase;
  $('webBase').value = webBase;
  showView(Boolean(token));
});

// --- login / logout ---

$('login').addEventListener('click', () => {
  status('login-status', t('loggingIn'));
  send('login', {email: $('email').value.trim(), password: $('password').value})
    .then(() => {
      status('login-status', '');
      showView(true);
    })
    .catch((error) => status('login-status', error.message, 'error'));
});

$('password').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('login').click();
});

$('logout').addEventListener('click', () => {
  send('logout').then(() => {
    $('result').hidden = true;
    showView(false);
  });
});

// --- buscador ---

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('tab--active', t === tab));
    $('word-label').textContent = MODES[mode].word;
    $('context-label').textContent = MODES[mode].context;
  });
});

// Enter en el contexto busca; Shift+Enter hace salto de línea.
$('context').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('search-form').requestSubmit();
  }
});

$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const word = $('word').value.trim();
  if (!word) return;

  const result = $('result');
  result.hidden = false;
  result.innerHTML = `<div class="coco-loading">${t('searching')}</div>`;
  $('search').disabled = true;

  // sin URL: lo que se busca aquí no viene de una página
  const context = $('context').value.trim();
  const show = (data) => renderResultInto(result, data, {
    searchedWord: word,
    noContext: !context,
    onError: (message) => (result.innerHTML = `<div class="coco-error">${escapeHtml(message)}</div>`),
  });
  searchStreaming({word, context, mode}, show)
    .then(show)
    .catch((error) => {
      result.innerHTML = `<div class="coco-error">${escapeHtml(error.message)}</div>`;
      // sesión caducada o inexistente: de vuelta al login en vez de dejar un buscador que no sirve
      if ([t('noSession'), t('sessionExpired')].includes(error.message)) {
        send('logout').then(() => showView(false));
      }
    })
    .finally(() => ($('search').disabled = false));
});

// Selector de idioma: solo si estudias más de uno (mismo criterio que el popover).
function renderLanguages() {
  const select = $('lang');
  Promise.all([send('languages'), send('config')])
    .then(([{language_roles: roles}, {languageRoleId}]) => {
      if (!roles || roles.length < 2) return;
      const current = languageRoleId || (roles.find((r) => r.active) || roles[0]).id;
      select.innerHTML = roles
        .map((r) => `<option value="${r.id}" ${r.id === current ? 'selected' : ''}>${escapeHtml(r.name || '')}</option>`)
        .join('');
      select.hidden = false;
      select.onchange = () => send('setLanguage', {languageRoleId: Number(select.value)});
    })
    .catch(() => {});
}

// --- servidores ---

$('save').addEventListener('click', () => {
  chrome.storage.local
    .set({apiBase: $('apiBase').value.trim(), webBase: $('webBase').value.trim()})
    .then(() => status('servers-status', t('serversSaved'), 'ok'));
});
