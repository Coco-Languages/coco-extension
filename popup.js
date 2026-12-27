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
    restoreLastSearch();
    $('word').focus();
  } else {
    $('email').focus();
  }
}

send('config').then(({apiBase, webBase, token}) => {
  $('apiBase').value = apiBase;
  $('webBase').value = webBase;
  $('share').href = `${webBase}/compartir`;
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
    closeCardForm();
    currentSearch = inFlight = null;
    $('search').disabled = false;
    $('result').hidden = true;
    collapseForm(false);
    showView(false);
  });
});

// --- buscador ---

function setMode(next) {
  mode = MODES[next] ? next : 'meaning';
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('tab--active', tab.dataset.mode === mode));
  $('word-label').textContent = MODES[mode].word;
  $('context-label').textContent = MODES[mode].context;
}

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  autoFold = false;
  setMode(tab.dataset.mode);
}));
$('search-form').addEventListener('input', () => (autoFold = false));

// Enter en el contexto busca; Shift+Enter hace salto de línea.
$('context').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('search-form').requestSubmit();
  }
});

// La búsqueda que espera a la IA. Enter otra vez con la misma (Paco, 24/11: Enter en la oración
// mientras buscaba) no la repite: avisa. Otra búsqueda distinta sí reemplaza a la anterior.
let inFlight = null;
// La última que se envió: lo que llegue tarde de una anterior ya no se pinta ni se mide.
let currentSearch = null;

$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const word = $('word').value.trim();
  if (!word) return;
  const key = JSON.stringify([word, $('context').value.trim(), mode]);
  if (inFlight === key) return showNotice(t('searchInProgress'));

  stopRestore(); // una búsqueda nueva: la anterior, si llega, ya no se pinta encima
  showSearching();
  $('search').disabled = true;

  // sin URL: lo que se busca aquí no viene de una página. remember: el service worker la guarda
  // como la última búsqueda (restoreLastSearch).
  const context = $('context').value.trim();
  const search = (currentSearch = {});
  const onScreen = () => currentSearch === search;
  const show = (data) => onScreen() && showResult(data, word, context);
  inFlight = key;
  autoFold = true;
  searchStreaming({word, context, mode, remember: true}, show, onScreen)
    .then(show)
    .catch((error) => (onScreen() ? showError(error) : reportBug(error)))
    .finally(() => {
      if (!onScreen()) return;
      inFlight = null;
      $('search').disabled = false;
    });
});

function showNotice(text) {
  let note = document.querySelector('.search-notice');
  if (!note) {
    note = document.createElement('div');
    note.className = 'search-notice';
    note.setAttribute('role', 'status');
    $('search').insertAdjacentElement('afterend', note);
  }
  note.textContent = text;
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => note.remove(), 3000);
}

function showSearching() {
  $('result').hidden = false;
  $('result').innerHTML = `<div class="coco-loading">${t('searching')}</div>`;
}

// Con una respuesta en pantalla el buscador se pliega en una lupa en la cabecera: se ve la
// respuesta, no el formulario y la respuesta a la vez. En la app es una barra (terms/show); en un
// popup de 340 px la barra pesaba más que la respuesta (Michael, 4/11). Tocar la lupa lo abre.
//
// Se pliega solo una vez por búsqueda, con la primera respuesta parcial (al final, todo saltaría hacia
// arriba). Si ya estás escribiendo otra, o lo reabriste con la lupa, se queda abierto (autoFold).
let autoFold = false;

function collapseForm(collapsed) {
  $('search-form').hidden = collapsed;
  $('newsearch').hidden = !collapsed;
}

$('newsearch').addEventListener('click', () => {
  collapseForm(false);
  $('word').focus();
  $('word').select();
});

function showResult(data, word, context) {
  $('result').hidden = false;
  if (autoFold) collapseForm(true);
  autoFold = false;
  renderResultInto($('result'), data, {
    searchedWord: word,
    noContext: !context,
    yourSentence: context,
    onChange: rememberResult,
    onSaved: () => resetAfterSave(data),
    onError: (message) => ($('result').innerHTML = `<div class="coco-error">${escapeHtml(message)}</div>`),
    // una opción de "¿cómo digo?": se busca como palabra normal, con su oración
    onSearch: (word, optionContext) => {
      setMode('meaning');
      $('word').value = word;
      $('context').value = optionContext;
      $('search-form').requestSubmit();
    },
  });
}

// Tras agregar a la lista o al mazo, el diccionario vuelve a vacío para la siguiente búsqueda
// (Paco, 10/11: había que borrar la palabra y el contexto cada vez). Se queda solo la confirmación
// (y la carta creada, si fue al mazo), y se olvida la última búsqueda.
function resetAfterSave(data) {
  const actions = $('result').querySelector('.coco-actions');
  const term = data.captured_term && data.captured_term.term;
  $('result').innerHTML = `${term ? `<div class="coco-saved-term">${escapeHtml(term)}</div>` : ''}${actions ? actions.outerHTML : ''}`;
  $('word').value = '';
  $('context').value = '';
  collapseForm(false);
  $('word').focus();
  send('rememberSearch', null).catch(() => {});
}

function showError(error) {
  reportBug(error);
  const message = error.message || error;
  $('result').hidden = false;
  $('result').innerHTML = `<div class="coco-error">${escapeHtml(message)}</div>`;
  collapseForm(false); // para reintentar, también si ya se veía una parte
  // sesión caducada o inexistente: de vuelta al login en vez de dejar un buscador que no sirve
  if ([t('noSession'), t('sessionExpired')].includes(message)) {
    send('logout').then(() => showView(false));
  }
}

// La última búsqueda (del popup o de la burbuja) sigue en el popup hasta que haces otra (Michael,
// 30/10): cerrarlo para leer la página o copiar algo no la borra. Lo que hiciste después (lista,
// mazo, nota, otro sentido) también se recuerda, para no ofrecer "A mi lista" otra vez.
function rememberResult(data, termId) {
  send('updateLastSearch', {data, termId}).catch(() => {});
}

// Quita el listener de restoreLastSearch (si quedó esperando una búsqueda a medias).
let stopRestore = () => {};

function restoreLastSearch() {
  chrome.storage.session.get('lastSearch').then(({lastSearch: last}) => {
    if (!last || !last.word) return;
    $('word').value = last.word;
    $('context').value = last.context || '';
    setMode(last.mode);
    $('word').select(); // escribir encima empieza otra búsqueda
    autoFold = true;
    if (last.data && last.data.error) return showError(last.data.error);
    if (last.data) return showResult(last.data, last.word, last.context);

    // cerraste el popup a media búsqueda: sigue en el service worker y llega aquí al terminar
    showSearching();
    const onChanged = (changes, area) => {
      const fresh = area === 'session' && changes.lastSearch && changes.lastSearch.newValue;
      if (!fresh || !fresh.data) return;
      chrome.storage.onChanged.removeListener(onChanged);
      if (fresh.word !== last.word) return;
      if (fresh.data.error) showError(fresh.data.error);
      else showResult(fresh.data, fresh.word, fresh.context);
    };
    chrome.storage.onChanged.addListener(onChanged);
    stopRestore = () => chrome.storage.onChanged.removeListener(onChanged);
  });
}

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

// --- carta propia (el "+") ---
// La misma carta que /cartas/nueva en la app: frente, dorso, pista y nota; si marcas la casilla, Coco
// la revisa antes de guardarla y, si sugiere un cambio, eliges la tuya o la suya (ninguna marcada).

const CARD_FIELDS = [
  ['front', 'customCardFront', 'customCardFrontPlaceholder', 2],
  ['back', 'customCardBack', 'customCardBackPlaceholder', 2],
  ['hint', 'customCardHint', 'customCardHintPlaceholder', 1],
  ['note', 'customCardNote', 'customCardNotePlaceholder', 1],
];

function fillCardFields(form, card = {}) {
  form.querySelector('.card-fields').innerHTML = CARD_FIELDS.map(([name, label, placeholder, rows]) => `
    <label>${escapeHtml(t(label))}
      <textarea name="${name}" rows="${rows}" placeholder="${escapeHtml(t(placeholder))}">${escapeHtml(card[name] || '')}</textarea>
    </label>`).join('');
}

function readCard(form) {
  return Object.fromEntries(CARD_FIELDS.map(([name]) => [name, form.querySelector(`[name="${name}"]`).value.trim()]));
}

// Lo que se veía antes de abrir la carta (buscador, respuesta, lupa), para volver tal cual.
let beforeCard = null;

function openCardForm() {
  if (!beforeCard) beforeCard = {form: $('search-form').hidden, result: $('result').hidden, newsearch: $('newsearch').hidden};
  $('search-form').hidden = true;
  $('result').hidden = true;
  $('newsearch').hidden = true;
  $('newcard').hidden = true;
  $('card-suggestion').hidden = true;
  $('card-form').hidden = false;
  fillCardFields($('card-form'));
  status('card-status', '');
  $('card-form').querySelector('[name="front"]').focus();
}

function closeCardForm() {
  $('card-form').hidden = true;
  $('card-suggestion').hidden = true;
  $('newcard').hidden = false;
  if (beforeCard) {
    $('search-form').hidden = beforeCard.form;
    $('result').hidden = beforeCard.result;
    $('newsearch').hidden = beforeCard.newsearch;
  }
  beforeCard = null;
}

function saveCustomCard(card, review, statusId) {
  return send('createCustomCard', {card, review}).then(() => {
    // como en la app: vuelve al formulario vacío, listo para otra
    $('card-suggestion').hidden = true;
    $('card-form').hidden = false;
    fillCardFields($('card-form'));
    // si la IA falló, la carta entró sin revisar: se dice (como CustomCardsController#notice_key)
    const failed = review && review.meta && review.meta.error;
    const key = !review || !review.ok ? 'customCardAdded' : failed ? 'customCardAddedUnreviewed' : 'customCardAddedReviewed';
    status('card-status', t(key, [card.front, card.back]), 'ok');
  }).catch((error) => status(statusId, error.message, 'error'));
}

function showSuggestion(card, result) {
  $('card-form').hidden = true;
  $('card-suggestion').hidden = false;
  $('card-reason').textContent = result.reason || '';
  status('suggestion-status', '');
  // draft: tu carta antes de la revisión, para la historia de la carta (el servidor añade first_saved)
  const revision = {ok: false, reason: result.reason, suggested: result.card, meta: result.meta, draft: card};
  document.querySelectorAll('.card-choice').forEach((form) => {
    const chosen = form.dataset.chosen;
    fillCardFields(form, chosen === 'coco' ? result.card : card);
    form.onsubmit = (event) => {
      event.preventDefault();
      const picked = readCard(form);
      if (!picked.front || !picked.back) return status('suggestion-status', t('customCardBlank'), 'error');
      saveCustomCard(picked, {...revision, chosen}, 'suggestion-status');
    };
  });
}

$('newcard').addEventListener('click', openCardForm);
$('card-cancel').addEventListener('click', closeCardForm);

$('card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const card = readCard($('card-form'));
  if (!card.front || !card.back) return status('card-status', t('customCardBlank'), 'error');

  $('card-save').disabled = true;
  const done = () => ($('card-save').disabled = false);
  if (!$('card-review').checked) return saveCustomCard(card, null, 'card-status').finally(done);

  status('card-status', t('customCardReviewing'));
  send('reviewCard', {card})
    .then((result) => (result.ok ? saveCustomCard(card, {ok: true, meta: result.meta, draft: card}, 'card-status') : showSuggestion(card, result)))
    .catch((error) => status('card-status', error.message, 'error'))
    .finally(done);
});

// --- servidores ---

$('save').addEventListener('click', () => {
  chrome.storage.local
    .set({apiBase: $('apiBase').value.trim(), webBase: $('webBase').value.trim()})
    .then(() => status('servers-status', t('serversSaved'), 'ok'));
});
