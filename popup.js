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
    restoreDraft();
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
// captureRole: el idioma que se ve elegido (null = aún no se sabe: manda el del service worker).
let captureRole = null;

function renderLanguages() {
  const select = $('lang');
  captureRole = null;
  Promise.all([send('languages'), send('config')])
    .then(([{language_roles: roles}, {languageRoleId}]) => {
      if (!roles || !roles.length) return;
      const current = languageRoleId || (roles.find((r) => r.active) || roles[0]).id;
      captureRole = current;
      if (roles.length < 2) return;
      select.innerHTML = roles
        .map((r) => `<option value="${r.id}" ${r.id === current ? 'selected' : ''}>${escapeHtml(r.name || '')}</option>`)
        .join('');
      select.hidden = false;
      select.onchange = () => {
        captureRole = Number(select.value);
        send('setLanguage', {languageRoleId: captureRole});
      };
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

// Lo que se está revisando o guardando: {languageRoleId}. Solo una a la vez (un doble clic no guarda dos).
// Cancelar o salir la suelta: lo que conteste el servidor después ya no guarda ni pinta nada. El idioma es el
// del momento de enviarla, y sigue siendo ese al elegir entre la tuya y la de Coco.
let cardJob = null;

// phase: 'review' (se puede cancelar), 'choose' (la sugerencia, esperando que elijas) o 'save' (ya va en
// camino: cancelar no la detendría). null = libre.
function lockCard(phase) {
  const busy = phase === 'review' || phase === 'save';
  document.querySelectorAll('#card-form textarea, #card-form input, #card-save, #card-suggestion textarea, #card-suggestion button')
    .forEach((el) => (el.disabled = busy));
  $('card-cancel').disabled = phase === 'save';
  $('lang').disabled = Boolean(phase);
}

// body.carding esconde el buscador y la respuesta sin tocarlos: al cerrar siguen como estaban, aunque
// mientras tanto haya llegado una búsqueda.
function openCardForm(draft) {
  cardJob = null;
  document.body.classList.add('carding');
  $('card-suggestion').hidden = true;
  $('card-form').hidden = false;
  fillCardFields($('card-form'), draft);
  $('card-review').checked = Boolean(draft && draft.review);
  status('card-status', '');
  lockCard(null);
  $('card-form').querySelector('[name="front"]').focus();
}

function closeCardForm() {
  cardJob = null;
  document.body.classList.remove('carding');
  $('card-form').hidden = true;
  $('card-suggestion').hidden = true;
  lockCard(null);
}

// El borrador: cerrar el popup (basta un clic en la página, para copiar algo) no borra lo escrito. En
// storage.session, como la última búsqueda. Lo olvidan Cancelar, cerrar sesión y guardar la carta
// (createCustomCard, en el service worker: el popup puede haberse cerrado antes de que conteste).
function rememberDraft() {
  chrome.storage.session.set({cardDraft: {...readCard($('card-form')), review: $('card-review').checked}});
}

function restoreDraft() {
  chrome.storage.session.get('cardDraft').then(({cardDraft: draft}) => {
    if (draft && CARD_FIELDS.some(([name]) => draft[name])) openCardForm(draft);
  });
}

function saveCustomCard(job, card, review, statusId) {
  lockCard('save');
  return send('createCustomCard', {card, review, languageRoleId: job.languageRoleId}).then(() => {
    if (cardJob !== job) return;
    // como en la app: vuelve al formulario vacío, listo para otra
    openCardForm();
    // si la IA falló, la carta entró sin revisar: se dice (como CustomCardsController#notice_key)
    const failed = review && review.meta && review.meta.error;
    const key = !review || !review.ok ? 'customCardAdded' : failed ? 'customCardAddedUnreviewed' : 'customCardAddedReviewed';
    status('card-status', t(key, [card.front, card.back]), 'ok');
  }).catch((error) => {
    if (cardJob !== job) return;
    // el formulario queda libre; la sugerencia sigue esperando, con el mismo idioma
    const choosing = statusId === 'suggestion-status';
    if (!choosing) cardJob = null;
    lockCard(choosing ? 'choose' : null);
    status(statusId, error.message, 'error');
  });
}

function showSuggestion(job, card, result) {
  $('card-form').hidden = true;
  $('card-suggestion').hidden = false;
  $('card-reason').textContent = result.reason || '';
  status('suggestion-status', '');
  // draft: tu carta antes de la revisión, para la historia de la carta (el servidor añade first_saved)
  const revision = {ok: false, reason: result.reason, suggested: result.card, meta: result.meta, draft: card};
  let saving = false;
  document.querySelectorAll('.card-choice').forEach((form) => {
    const chosen = form.dataset.chosen;
    fillCardFields(form, chosen === 'coco' ? result.card : card);
    form.onsubmit = (event) => {
      event.preventDefault();
      if (saving || cardJob !== job) return;
      const picked = readCard(form);
      if (!picked.front || !picked.back) return status('suggestion-status', t('customCardBlank'), 'error');
      saving = true;
      saveCustomCard(job, picked, {...revision, chosen}, 'suggestion-status').finally(() => (saving = false));
    };
  });
  lockCard('choose');
}

$('newcard').addEventListener('click', () => openCardForm());
document.querySelectorAll('.card-cancel').forEach((button) => button.addEventListener('click', () => {
  chrome.storage.session.remove('cardDraft');
  closeCardForm();
}));
$('card-form').addEventListener('input', rememberDraft);

$('card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (cardJob) return;
  const card = readCard($('card-form'));
  if (!card.front || !card.back) return status('card-status', t('customCardBlank'), 'error');

  const job = (cardJob = {languageRoleId: captureRole});
  status('card-status', '');
  if (!$('card-review').checked) return saveCustomCard(job, card, null, 'card-status');

  lockCard('review');
  status('card-status', t('customCardReviewing'));
  send('reviewCard', {card, languageRoleId: job.languageRoleId})
    .then((result) => {
      if (cardJob !== job) return;
      if (!result.ok) return showSuggestion(job, card, result);
      return saveCustomCard(job, card, {ok: true, meta: result.meta, draft: card}, 'card-status');
    })
    .catch((error) => {
      if (cardJob !== job) return;
      cardJob = null;
      lockCard(null);
      status('card-status', error.message, 'error');
    });
});

// --- servidores ---

$('save').addEventListener('click', () => {
  chrome.storage.local
    .set({apiBase: $('apiBase').value.trim(), webBase: $('webBase').value.trim()})
    .then(() => status('servers-status', t('serversSaved'), 'ok'));
});
