// Service worker: todas las llamadas al API pasan por aquí.
//
// Por qué no llamar directo desde el content script: la página de turno impone su propio CSP y
// el content script comparte ese origen, así que un fetch a Railway puede morir por política de
// la página. El service worker vive en el origen de la extensión y no tiene ese problema.

const DEFAULTS = {
  // la app nueva (repo `coco`) sirve el API y la web desde el mismo dominio
  apiBase: 'https://coco-production-d79a.up.railway.app',
  webBase: 'https://coco-production-d79a.up.railway.app',
};

async function config() {
  const stored = await chrome.storage.local.get(['apiBase', 'webBase', 'token', 'languageRoleId']);
  return {...DEFAULTS, ...stored};
}

async function api(path, {method = 'GET', body} = {}) {
  const {apiBase, token} = await config();
  if (!token) throw new Error(chrome.i18n.getMessage('noSession'));

  const res = await fetch(apiBase + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: token,
      // el porqué del veredicto y los errores llegan en el idioma de la extensión
      'Accept-Language': chrome.i18n.getUILanguage(),
    },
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

// Los idiomas que el usuario estudia, para el selector del popover.
function languages() {
  return api('/api/v1/my_languages');
}

function setLanguage({languageRoleId}) {
  return chrome.storage.local.set({languageRoleId}).then(() => ({languageRoleId}));
}

// Busca el término y crea el CapturedTerm (state: captured). Todavía no entra a la lista:
// esa decisión la toma el usuario en el popover.
async function search({word, context, url, mode}) {
  return api('/api/v1/ai_dictionary/search', {
    method: 'POST',
    body: {
      word_or_phrase: word,
      context_sentence: context,
      context_url: url,
      mode_hint: mode || 'meaning',
      language_role_id: await roleId(),
    },
  });
}

async function addToList({termId}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/captured_terms/${termId}/add_to_list${query}`, {method: 'PUT'});
}

// "¿No es este sentido?": misma respuesta que search, con la entrada nueva.
async function otherSense({termId}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  return api(`/api/v1/captured_terms/${termId}/other_sense${query}`, {method: 'POST'});
}

// "Al mazo" = carta por defecto sin preguntar nada. Las candidatas ya vienen del response_json
// guardado, así que esto no cuesta otra llamada a la IA. Se prefiere `definition` porque el
// frente nunca debe ser la palabra meta; si no hay definición se cae a la primera candidata.
async function toDeck({termId}) {
  const id = await roleId();
  const query = id ? `?language_role_id=${id}` : '';
  const {candidates} = await api(`/api/v1/captured_terms/${termId}/flashcard_candidates${query}`);
  const card = (candidates || []).find((c) => c.card_type === 'definition') || (candidates || [])[0];
  if (!card) throw new Error(chrome.i18n.getMessage('noCardMaterial'));

  const created = await api('/api/v1/flashcards', {
    method: 'POST',
    body: {
      captured_term_id: termId,
      card_type: card.card_type,
      front: card.front,
      back: card.back,
      extra: card.extra || {},
      language_role_id: id,
    },
  });
  return {...created, card_type: card.card_type};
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
  return chrome.storage.local.remove('token').then(() => ({}));
}

const HANDLERS = {search, addToList, otherSense, toDeck, login, logout, languages, setLanguage, config: () => config()};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = HANDLERS[msg.type];
  if (!handler) return false;

  handler(msg.payload || {})
    .then((data) => sendResponse({ok: true, data}))
    .catch((error) => sendResponse({ok: false, error: error.message}));

  return true; // respuesta asíncrona
});
