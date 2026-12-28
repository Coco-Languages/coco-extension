// Service worker: todas las llamadas al API pasan por aquí.
//
// Por qué no llamar directo desde el content script: la página de turno impone su propio CSP y
// el content script comparte ese origen, así que un fetch a Railway puede morir por política de
// la página. El service worker vive en el origen de la extensión y no tiene ese problema.

const DEFAULTS = {
  // la app nueva (repo `coco`) sirve el API y la web desde el mismo dominio (www; mycoco.us a secas
  // redirige y un fetch con redirect pierde el POST). La URL de Railway sigue en host_permissions:
  // quien la guardó en "Servidores" sigue funcionando.
  apiBase: 'https://www.mycoco.us',
  webBase: 'https://www.mycoco.us',
};

async function config() {
  const stored = await chrome.storage.local.get(['apiBase', 'webBase', 'token', 'languageRoleId']);
  return {...DEFAULTS, ...stored};
}

function headers(token) {
  return {
    'Content-Type': 'application/json',
    Authorization: token,
    // el porqué del veredicto y los errores llegan en el idioma de la extensión
    'Accept-Language': chrome.i18n.getUILanguage(),
  };
}

async function api(path, {method = 'GET', body} = {}) {
  const {apiBase, token} = await config();
  if (!token) throw new Error(chrome.i18n.getMessage('noSession'));

  const res = await fetch(apiBase + path, {
    method,
    headers: headers(token),
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error(chrome.i18n.getMessage('sessionExpired'));
  if (!res.ok) throw new Error(data.error || chrome.i18n.getMessage('serverStatus', String(res.status)));
  return data;
}

// El idioma en el que se captura. Si el usuario no ha elegido, manda null y el backend usa el
// rol activo de la cuenta. La elección se recuerda entre sesiones.
async function roleId() {
  const {languageRoleId} = await config();
  return languageRoleId || null;
}

// Cuánto tardó en verse la respuesta (searchStreaming). Un servidor viejo contesta 404 y no pasa nada.
function searchTiming(timing) {
  return api('/api/v1/ai_dictionary/timing', {method: 'POST', body: timing});
}

// Los idiomas que el usuario estudia, para el selector del popover.
function languages() {
  return api('/api/v1/my_languages');
}

function setLanguage({languageRoleId}) {
  return chrome.storage.local.set({languageRoleId}).then(() => ({languageRoleId}));
}

// Busca el término y crea el CapturedTerm (state: captured). Todavía no entra a la lista:
// esa decisión la toma el usuario en el popover.
async function searchBody({word, context, url, mode}) {
  return {
    word_or_phrase: word,
    context_sentence: context,
    context_url: url,
    mode_hint: mode || 'meaning',
    language_role_id: await roleId(),
  };
}

async function search(payload) {
  return api('/api/v1/ai_dictionary/search', {method: 'POST', body: await searchBody(payload)});
}

// La misma búsqueda en dos tiempos: el servidor manda NDJSON, primero {head} (gloss, banda) en
// cuanto la IA lo escribe y al final {result} (lo mismo que search) o {error}. Un servidor que no
// la conoce contesta 404 y se cae a search.
async function searchStream(payload, onHead) {
  const {apiBase, token} = await config();
  if (!token) throw new Error(chrome.i18n.getMessage('noSession'));

  const res = await fetch(apiBase + '/api/v1/ai_dictionary/search_stream', {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify(await searchBody(payload)),
  });
  if (res.status === 404) return search(payload);
  if (res.status === 401) throw new Error(chrome.i18n.getMessage('sessionExpired'));
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || chrome.i18n.getMessage('serverStatus', String(res.status)));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const {done, value} = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), {stream: !done});
    let cut;
    while ((cut = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.head) onHead(msg.head);
      if (msg.result) return msg.result;
      if (msg.error) throw new Error(msg.error);
    }
    if (done) throw new Error(chrome.i18n.getMessage('serverStatus', String(res.status)));
  }
}

async function addToList({termId}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/captured_terms/${termId}/add_to_list${query}`, {method: 'PUT'});
}

// Tu nota sobre la entrada (vacía = sin nota). `was`: la que se veía al editarla; si mientras tanto cambió por
// otro lado (la web, una fusión), Coco conserva las dos. Devuelve la entrada.
async function saveNote({termId, note, was}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/captured_terms/${termId}/note${query}`, {method: 'PUT', body: {note, note_was: was}});
}

// "¿No es este sentido?": misma respuesta que search, con la entrada nueva. `responseId`: la respuesta
// que se ve (buscar A, luego B, luego A otra vez vuelve a la de A, que no es la última). Un Coco de
// antes lo ignora y rechaza la última.
async function otherSense({termId, responseId}) {
  const id = await roleId();
  const params = new URLSearchParams();
  if (id) params.set('language_role_id', id);
  if (responseId) params.set('response_id', responseId);
  const query = params.toString() ? `?${params}` : '';
  return api(`/api/v1/captured_terms/${termId}/other_sense${query}`, {method: 'POST'});
}

// Las cartas que se pueden sacar de una entrada (FlashcardCandidates en Coco, sin IA: salen de la
// respuesta guardada). Se eligen antes de crear (Michael, 12/11). `option`: el "+ Carta" de una fila
// de "¿cómo digo?", solo las de esa opción (con tu oración / solo la frase). Un servidor de antes del
// 12/11 no manda `option`: ahí candidates[option] era la de esa opción.
// `responseId`: la respuesta que se está viendo (search → response_id). Sin él Coco usa la primera
// búsqueda de la entrada, y si buscaste la misma frase dos veces las opciones pueden ser otras
// (Paco, 24/11: "I can't wait for" armaba la carta de "I'm really looking forward to").
async function cardCandidates({termId, option, responseId}) {
  const id = await roleId();
  const params = new URLSearchParams();
  if (id) params.set('language_role_id', id);
  if (responseId) params.set('response_id', responseId);
  const query = params.toString() ? `?${params}` : '';
  const {candidates = []} = await api(`/api/v1/captured_terms/${termId}/flashcard_candidates${query}`);
  if (option == null) return candidates;
  if (candidates.some((c) => c.option != null)) return candidates.filter((c) => c.option === option);
  return candidates[option] ? [candidates[option]] : [];
}

// Editar / borrar la carta recién creada (Michael, 12/11: como "Editar carta" en la app).
async function updateCard({cardId, front, back}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/flashcards/${cardId}${query}`, {method: 'PUT', body: {front, back}});
}

async function deleteCard({cardId}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/flashcards/${cardId}${query}`, {method: 'DELETE'});
}

async function createCard({termId, card}) {
  const id = await roleId();
  const created = await api('/api/v1/flashcards', {
    method: 'POST',
    body: {
      captured_term_id: termId,
      card_type: card.card_type,
      front: card.front,
      back: card.back,
      extra: card.extra || {},
      // la búsqueda de donde salió la candidata: de ella salen la oración y el contenido de la carta
      // (Opción A, Michael, 23/12/2026). Un Coco de antes no lo manda y no pasa nada.
      response_id: card.response_id,
      language_role_id: id,
    },
  });
  return {...created, card_type: card.card_type};
}

// Carta propia (el "+" del popup; coco CustomCardsController): frente, dorso, pista y nota.
// reviewCard = la revisión opcional de Coco (CardReview en el servidor; nunca falla por la IA).
// languageRoleId: el idioma que se veía al enviarla; la revisión y el guardado usan el mismo.
async function reviewCard({card, languageRoleId}) {
  const id = languageRoleId || (await roleId());
  return api('/api/v1/flashcards/review', {method: 'POST', body: {...card, language_role_id: id}});
}

// review: lo que dijo Coco y cuál elegiste (null si no la pediste), igual que extra["review"] en la app
async function createCustomCard({card, review, languageRoleId}) {
  const id = languageRoleId || (await roleId());
  const extra = {hint: card.hint || undefined, note: card.note || undefined, review: review || undefined};
  const created = await api('/api/v1/flashcards', {
    method: 'POST',
    body: {card_type: 'custom', front: card.front, back: card.back, extra, language_role_id: id},
  });
  await chrome.storage.session.remove('cardDraft'); // ya está guardada: que el popup no la ofrezca otra vez
  return created;
}

// "¿Algo raro?": un Report con la entrada, la nota y la respuesta que se ve, que puede no ser
// la última de la entrada. Un Coco de antes la ignora y guarda la última.
async function report({termId, responseId, note}) {
  return api('/api/v1/reports', {method: 'POST', body: {captured_term_id: termId, response_id: responseId, note}});
}

async function login({email, password}) {
  const {apiBase} = await config();
  const res = await fetch(apiBase + '/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({user: {email, password}}),
  });

  // El JWT viene en el header `authorization`, no en el cuerpo (mismo contrato que la webapp).
  const token = res.headers.get('authorization');
  if (!res.ok || !token) throw new Error(chrome.i18n.getMessage('badLogin'));

  const user = await res.json().catch(() => ({}));
  await chrome.storage.local.set({token});
  return {email: user.email};
}

// Cerrar sesión solo borra el JWT: servidores e idioma elegido se quedan.
function logout() {
  return chrome.storage.local.remove('token').then(() => chrome.storage.session.remove(['lastSearch', 'cardDraft'])).then(() => ({}));
}

// La última búsqueda del popup ({word, context, mode, data}; data null = en curso, {error} = falló).
// En storage.session: sobrevive a cerrar el popup, no a cerrar Chrome.
function rememberSearch(lastSearch) {
  return chrome.storage.session.set({lastSearch}).then(() => ({}));
}

// Lo que hiciste después con esa entrada (lista, mazo, nota, otro sentido): se cambia `data` solo
// si sigue siendo la última búsqueda (termId = la entrada que se mostraba).
async function updateLastSearch({data, termId}) {
  const {lastSearch} = await chrome.storage.session.get('lastSearch');
  const shown = lastSearch && lastSearch.data && lastSearch.data.captured_term;
  if (shown && shown.id === termId) await rememberSearch({...lastSearch, data});
  return {};
}

// Errores de la extensión → POST /api/v1/client_errors → Sentry (el servidor les pone
// source: extension). Sin sesión también se mandan. Cada error, una vez por vida del service
// worker y hasta 20, para que un bucle no llene Sentry.
const reported = new Set();

async function reportError({message, stack, context}) {
  const key = `${context}|${message}`;
  if (reported.has(key) || reported.size >= 20) return {};
  reported.add(key);
  const {apiBase, token} = await config();
  await fetch(apiBase + '/api/v1/client_errors', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...(token ? {Authorization: token} : {})},
    body: JSON.stringify({message, stack, context, version: chrome.runtime.getManifest().version}),
  }).catch(() => {});
  return {};
}

// Solo bugs (TypeError, ReferenceError...): los errores del API son Error a secas y el servidor ya los ve.
function reportBug(error) {
  if (error && error.name && error.name !== 'Error') reportError({message: error.message, stack: error.stack, context: 'background'});
}

self.addEventListener('error', (event) => reportError({message: event.message, stack: event.error && event.error.stack, context: 'background'}));
self.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason || {};
  reportError({message: reason.message || String(event.reason), stack: reason.stack, context: 'background'});
});

const HANDLERS = {reportError, search, searchTiming, rememberSearch, updateLastSearch, addToList, otherSense, saveNote, cardCandidates, createCard, reviewCard, createCustomCard, updateCard, deleteCard, report, login, logout, languages, setLanguage, config: () => config()};

// searchStream va por un puerto: manda dos mensajes (la cabeza y la respuesta completa).
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'search') return;
  // si cerraron el popover, el puerto ya no está: la búsqueda termina igual en el servidor
  const post = (msg) => { try { port.postMessage(msg); } catch (_) {} };
  port.onMessage.addListener((payload) => {
    const {remember, ...search} = payload || {};
    // se recuerda hasta la siguiente búsqueda (del popup o de la burbuja): al abrir el popup sigue
    // ahí. Se guarda aquí y no en el popup porque el popup muere al cerrarse, aunque la búsqueda siga.
    const keep = (data) => remember && rememberSearch({word: search.word, context: search.context, mode: search.mode, data});
    keep(null);
    searchStream(search, (head) => post({head}))
      .then((data) => { keep(data); post({ok: true, data}); })
      .catch((error) => { reportBug(error); keep({error: error.message}); post({ok: false, error: error.message}); });
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = HANDLERS[msg.type];
  if (!handler) return false;

  handler(msg.payload || {})
    .then((data) => sendResponse({ok: true, data}))
    .catch((error) => { reportBug(error); sendResponse({ok: false, error: error.message}); });

  return true; // respuesta asíncrona
});
