// Burbuja de selección + popover. Todo vive dentro de un Shadow DOM para que el CSS de la
// página no lo toque (ni al revés).
//
// Interacción (acordada con Paco): seleccionas texto -> sale una burbuja -> clic -> popover con
// lo mínimo para entender y seguir leyendo: gloss, aviso de unidad, nivel + veredicto y dos acciones.
// Ignorar no es un botón: es cerrar.
//
// El render del resultado, los chips y el CSS viven en render.js (compartido con el popup del ícono).

const UI_ID = 'coco-capture-root';

const MAX_SELECTION = 120; // arriba de esto es un párrafo, no un término

let host = null;
let root = null;
let lastSelection = null;

function mountUI() {
  if (host) return;
  host = document.createElement('div');
  host.id = UI_ID;
  host.style.cssText = 'all: initial; position: absolute; top: 0; left: 0; z-index: 2147483647;';
  root = host.attachShadow({mode: 'open'});

  const style = document.createElement('style');
  style.textContent = CSS;
  root.appendChild(style);
  document.documentElement.appendChild(host);

  // Las letras del sistema de diseño: @font-face solo vale en el documento, no dentro del Shadow DOM
  // (render.js, fontFaceCss). Con nombre propio ("Coco Figtree"), no tocan las letras de la página.
  if (!document.getElementById('coco-capture-fonts')) {
    const fonts = document.createElement('style');
    fonts.id = 'coco-capture-fonts';
    fonts.textContent = fontFaceCss((path) => chrome.runtime.getURL(path));
    (document.head || document.documentElement).appendChild(fonts);
  }

  // Las teclas que se escriben en el popover no salen a la página: desde fuera del shadow DOM el
  // evento parece venir de un <div>, no de un campo, y YouTube lo tomaba como atajo ("m" silenciaba,
  // "k" pausaba; Michael, 12/11). Escape sigue cerrando.
  ['keydown', 'keyup', 'keypress'].forEach((type) => host.addEventListener(type, (event) => {
    if (type === 'keydown' && event.key === 'Escape') clearUI();
    event.stopPropagation();
  }));
}

// La oración donde cayó la selección. Es lo que la extensión aporta de verdad: el contexto es
// obligatorio en la metodología y nadie lo copia a mano.
//
// Se arma con el texto del bloque (párrafo, celda, elemento de lista) donde empieza la selección, no solo
// con su nodo: un enlace, una negrita o una cursiva parten la oración en varios nodos, y antes la palabra
// llegaba sola (Wikipedia, periódicos). De los bloques vecinos no se toma nada.
function sentenceAround(range) {
  const first = firstSelectedText(range);
  if (!first) return '';

  let text = '';
  let start = -1;
  let end = -1;
  readText(blockOf(first), (piece, node) => {
    const [from, to] = node ? selectedPart(range, node) : [0, 0];
    const add = (part) => { text += node && !keepsLineBreaks(node) ? part.replace(/\s+/g, ' ') : part; };
    add(piece.slice(0, from));
    if (to > from) {
      if (start < 0) start = text.length;
      add(piece.slice(from, to));
      end = text.length;
    }
    add(piece.slice(to));
  });
  return start < 0 ? '' : sentenceIn(text, start, end).replace(/ {2,}/g, ' ');
}

// Qué parte de este nodo de texto está seleccionada: [desde, hasta], iguales si ninguna.
function selectedPart(range, node) {
  if (!range.intersectsNode(node)) return [0, 0];
  return [node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : node.length];
}

// El primer texto seleccionado de verdad: la selección puede empezar al final del nodo anterior, o en un
// elemento (triple clic).
function firstSelectedText(range) {
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let node = walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode : walker.nextNode();
  while (node && !node.data.slice(...selectedPart(range, node)).trim()) node = walker.nextNode();
  return node;
}

// El bloque que contiene ese texto. Un editor (contenteditable) es una frontera: lo que escribes no se
// mezcla con la página.
function blockOf(text) {
  let el = text.parentElement;
  while (el.parentElement && isInline(el) && !el.matches(NOT_PROSE) && el.isContentEditable === el.parentElement.isContentEditable) el = el.parentElement;
  return el;
}

function isInline(el) {
  return /^(inline|contents|ruby)/.test(getComputedStyle(el).display);
}

function keepsLineBreaks(node) {
  return /^(pre|break)/.test(getComputedStyle(node.parentElement).whiteSpace);
}

// Lo que no es texto de la oración: campos y botones, y las notas al pie de Wikipedia ("[1]").
const NOT_PROSE = 'script, style, noscript, template, textarea, select, button, svg, sup.reference, rt, rp';

// content-visibility no hace nada en un elemento `inline` a secas (su texto se ve): solo cuenta en los demás.
function isHidden(style) {
  return style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0
    || (style.contentVisibility === 'hidden' && !/^(inline|contents)$/.test(style.display));
}

// El texto de `el`, nodo por nodo, como se lee en la página: sin lo oculto ni lo que no se puede seleccionar.
// Un salto de línea o un bloque metido adentro corta la oración.
function readText(el, add) {
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) add(child.data, child);
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    if (child.tagName === 'BR') { add('\n'); continue; }
    const style = getComputedStyle(child);
    if (child.matches(NOT_PROSE) || isHidden(style) || style.userSelect === 'none') continue;
    if (/^(absolute|fixed)$/.test(style.position)) continue; // flota encima (un globo de ayuda): no es parte de la línea
    if (!isInline(child) || child.isContentEditable !== el.isContentEditable) { add('\n'); continue; }
    readText(child, add);
  }
}

const MAX_SENTENCE = 400;

function sentenceIn(text, start, end) {
  if (!text.trim()) return '';
  const before = text.slice(0, start);
  const after = text.slice(end);
  const left = Math.max(before.lastIndexOf('.'), before.lastIndexOf('?'), before.lastIndexOf('!'), before.lastIndexOf('\n'));
  const rightCandidates = [after.indexOf('.'), after.indexOf('?'), after.indexOf('!'), after.indexOf('\n')].filter((i) => i >= 0);
  const right = rightCandidates.length ? Math.min(...rightCandidates) : -1;

  const sentence = text.slice(left + 1, right >= 0 ? end + right + 1 : text.length);
  // un texto larguísimo sin puntos: el pedazo donde está la palabra, no el principio
  const skip = end - left - 1 > MAX_SENTENCE ? start - left - 1 - MAX_SENTENCE / 2 : 0;
  return sentence.slice(Math.max(0, skip)).trim().slice(0, MAX_SENTENCE);
}

// Texto seleccionado dentro de un campo (textarea, input): lo que escribes, p. ej. en tu idioma
// para preguntar "¿cómo digo?". Ahí el Range apunta al <body> con un rect en cero, así que la
// burbuja salía en la esquina de la pantalla y el contexto era el texto de toda la página.
function fieldSelection() {
  const el = document.activeElement;
  if (!el || !/^(TEXTAREA|INPUT)$/.test(el.tagName)) return null;
  let start, end;
  try { ({selectionStart: start, selectionEnd: end} = el); } catch (_) { return null; } // input sin selección (email, number)
  if (start == null || start === end) return null;
  const text = el.value || '';
  return {el, word: text.slice(start, end).trim(), context: sentenceIn(text, start, end)};
}

function clearUI() {
  if (root) root.querySelectorAll('.coco-bubble, .coco-popover').forEach((el) => el.remove());
}

function place(el, rect) {
  // coordenadas de documento: el host es absolute, así que hay que sumar el scroll. Sin salirse
  // por la derecha: una selección cerca del borde dejaba el popover cortado (× y botones fuera).
  const maxLeft = document.documentElement.clientWidth - el.offsetWidth - 8;
  el.style.top = `${rect.bottom + window.scrollY + 8}px`;
  el.style.left = `${Math.max(8, Math.min(rect.left, maxLeft)) + window.scrollX}px`;
}

// Tras recargar o actualizar la extensión, este script sigue vivo en las pestañas ya abiertas pero
// sin extensión detrás ("Extension context invalidated"): se apaga en silencio hasta recargar la
// página, donde ya corre el nuevo.
function extensionAlive() {
  try { return Boolean(chrome.runtime && chrome.runtime.id); } catch (_) { return false; }
}

// Al servidor nunca va la dirección de la página, solo su dominio ("https://elpais.com"), y de un sitio
// privado (correo, chats, documentos, IAs, cuentas) o de red interna, nada. Espejo de
// Sense.public_origin y PRIVATE_HOSTS (coco/app/models/sense.rb): el servidor recorta igual, por si acaso.
const PRIVATE_HOSTS = new RegExp('(^|\\.)((mail|webmail|accounts?|login|app|platform|admin|dashboard|intranet)\\.|' +
  '(docs|drive|calendar|chat|keep|meet|gemini)\\.google|outlook\\.(live|office)|office|' +
  'teams\\.microsoft|copilot\\.microsoft|icloud|proton|whatsapp|messenger|facebook|instagram|' +
  'discord|slack|telegram|signal|linkedin|notion|chatgpt|claude|perplexity|excalidraw|codeshare|' +
  'fiverr|upwork|mycoco|localhost|vercel\\.app|railway\\.app)\\b');

function publicOrigin(href) {
  let url;
  try { url = new URL(href); } catch (_) { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const name = url.hostname.toLowerCase();
  if (PRIVATE_HOSTS.test(name) || !name.includes('.') || /^[\d.]+$/.test(name)) return null;
  return `${url.protocol}//${name}`;
}

function onSelectionEnd(event) {
  if (!extensionAlive()) return clearUI();
  if (host && event.composedPath().includes(host)) return; // clic dentro de nuestra UI

  setTimeout(() => {
    const field = fieldSelection();
    const selection = window.getSelection();
    const word = field ? field.word : selection ? selection.toString().trim() : '';
    if (!word || word.length > MAX_SELECTION) return clearUI();

    const range = field ? null : selection.getRangeAt(0);
    // lo que tú escribes (un campo, un editor) es tuyo, no de la página: sin dominio, el servidor
    // nunca lo enseña como ejemplo a otros
    const typed = field || document.activeElement?.isContentEditable;
    lastSelection = {
      word,
      context: field ? field.context : sentenceAround(range),
      url: typed ? null : publicOrigin(location.href),
    };
    showBubble(field ? fieldRect(field.el, event) : range.getBoundingClientRect());
  }, 0);
}

// Dónde poner la burbuja de un campo: donde soltaste el ratón (dentro del campo); con el
// teclado, debajo del campo.
function fieldRect(el, event) {
  const box = el.getBoundingClientRect();
  if (event.type !== 'mouseup') return box;
  return {left: event.clientX - 20, bottom: Math.min(event.clientY + 8, box.bottom)};
}

document.addEventListener('mouseup', onSelectionEnd);

// Seleccionar con el teclado (Shift + flechas) también saca la burbuja.
document.addEventListener('keyup', (event) => {
  if (event.key === 'Shift' || (event.shiftKey && event.key.startsWith('Arrow'))) onSelectionEnd(event);
});

document.addEventListener('mousedown', (event) => {
  if (host && event.composedPath().includes(host)) return;
  clearUI();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') clearUI();
});

function showBubble(rect) {
  mountUI();
  clearUI();

  const bubble = document.createElement('button');
  bubble.className = 'coco-bubble';
  bubble.textContent = t('bubble');
  bubble.addEventListener('click', () => (extensionAlive() ? openPopover(rect) : clearUI()));
  root.appendChild(bubble);
  place(bubble, rect);
}

function openPopover(rect) {
  clearUI();
  const popover = document.createElement('div');
  popover.className = 'coco-popover';
  popover.innerHTML = `
    <div class="coco-head">
      <span class="coco-term"></span>
      <select class="coco-lang" title="${t('captureLanguage')}" hidden></select>
      <button class="coco-close" title="${t('close')}">×</button>
    </div>
    <div class="coco-body"><div class="coco-loading">${t('searching')}</div></div>
  `;
  root.appendChild(popover);
  place(popover, rect);

  popover.querySelector('.coco-term').textContent = lastSelection.word;
  popover.querySelector('.coco-close').addEventListener('click', clearUI);

  renderLanguages(popover);
  runSearch(popover);
}

function runSearch(popover) {
  popover.querySelector('.coco-body').innerHTML = `<div class="coco-loading">${t('searching')}</div>`;
  // cerrada la burbuja, o reemplazada por otra búsqueda (otro idioma, una opción), lo que llegue tarde
  // ya no se pinta ni se mide
  const search = (popover.currentSearch = {});
  const onScreen = () => popover.isConnected && popover.currentSearch === search;
  const show = (data) => onScreen() && renderResult(popover, data);
  // remember: también queda como la última búsqueda del popup del ícono
  searchStreaming({...lastSelection, remember: true}, show, onScreen)
    .then(show)
    .catch((error) => { reportBug(error); if (onScreen()) renderError(popover, error.message); });
}

// Selector de idioma, al estilo del "Guardar en tablero" de Pinterest. Solo aparece si el usuario
// estudia más de un idioma: con uno solo sería ruido. Cambiar el idioma repite la búsqueda,
// porque la respuesta depende del idioma meta.
function renderLanguages(popover) {
  const select = popover.querySelector('.coco-lang');

  Promise.all([send('languages'), send('config')])
    .then(([{language_roles: roles}, {languageRoleId}]) => {
      if (!roles || roles.length < 2) return;

      const current = languageRoleId || (roles.find((r) => r.active) || roles[0]).id;
      select.innerHTML = roles
        .map((r) => `<option value="${r.id}" ${r.id === current ? 'selected' : ''}>${escapeHtml(r.name || '')}</option>`)
        .join('');
      select.hidden = false;

      select.addEventListener('change', () => {
        send('setLanguage', {languageRoleId: Number(select.value)}).then(() => runSearch(popover));
      });
    })
    .catch(() => {}); // sin idiomas se sigue con el rol activo de la cuenta
}

function renderResult(popover, data) {
  renderResultInto(popover.querySelector('.coco-body'), data, {
    searchedWord: lastSelection.word,
    noContext: !lastSelection.context,
    // tras agregar, el diccionario vuelve a vacío (Paco, 10/11): la próxima vez que abras el popup
    // no está la búsqueda de antes. Al mazo se queda un poco más, para leer la carta creada.
    onSaved: (action) => {
      send('rememberSearch', null).catch(() => {});
      // al mazo: espera mientras tengas el ratón encima (para tocar "Editar" en la carta creada) y
      // no se cierra mientras la editas; luego se cierra solo como siempre
      const closeLater = (ms) => setTimeout(() => {
        if (!popover.isConnected) return; // ya la cerraste: lo que haya en pantalla es otra búsqueda
        if (root.querySelector('.coco-card-preview--editing')) return; // la cierras con ×
        if (action !== 'list' && root.querySelector('.coco-popover:hover')) return closeLater(1500);
        clearUI();
      }, ms);
      closeLater(action === 'list' ? 1200 : 4000);
    },
    onChange: (fresh, termId) => send('updateLastSearch', {data: fresh, termId}).catch(() => {}),
    onError: (message) => renderError(popover, message),
    // una opción de "¿cómo digo?": se busca aquí mismo como palabra normal, con su oración
    onSearch: (word, context) => {
      // sin url: la oración la escribió la IA, no viene de esta página
      lastSelection = {...lastSelection, word, context, mode: 'meaning', url: undefined};
      popover.querySelector('.coco-term').textContent = word;
      runSearch(popover);
    },
  });
}

function renderError(popover, message) {
  popover.querySelector('.coco-body').innerHTML = `<div class="coco-error">${escapeHtml(message)}</div>`;
}

