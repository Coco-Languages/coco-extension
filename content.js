// Burbuja de selección + popover. Todo vive dentro de un Shadow DOM para que el CSS de la
// página no lo toque (ni al revés).
//
// Interacción (acordada con Paco): seleccionas texto -> sale una burbuja -> clic -> popover con
// lo mínimo para entender y seguir leyendo: gloss, aviso de unidad, nivel + veredicto y dos acciones.
// Ignorar no es un botón: es cerrar.

const UI_ID = 'coco-capture-root';

// Espejo de las bandas del prompt (app/services/ai_dictionary.rb, punto 9) y de levels.js en la
// webapp: [etiqueta, rango, tooltip]. La etiqueta es de frecuencia, no de importancia. El tooltip traduce la banda a "¿por qué me importa?" (curva de
// rendimiento decreciente: las primeras bandas valen muchísimo, las últimas casi nada).
const LEVELS = {
  1: ['Esencial', '1–100', 'Está entre las 100 palabras más usadas. Solas cubren cerca de la mitad de cualquier texto.'],
  2: ['Esencial', '100–300', 'Está entre las 300 palabras más usadas: el esqueleto del idioma. Aparece en casi cada oración.'],
  3: ['Muy común', '300–600', 'Está entre las 600 palabras más usadas. Vocabulario de todos los días.'],
  4: ['Muy común', '600–1.000', 'Está entre las 1.000 palabras más usadas. Esas 1.000 cubren ~76–88% de lo que lees u oyes. Pocas palabras valen tanto.'],
  5: ['Común', '1.000–2.000', 'Está entre la 1.000 y la 2.000. Con las primeras 2.000 cubres ~84–93% de un texto: ya puedes adivinar mucho por contexto.'],
  6: ['Intermedia', '2.000–3.500', 'Está entre la 2.000 y la 3.500. Con 3.000 palabras cubres ~88–94%. Cada palabra aquí suma menos, pero sigue sumando.'],
  7: ['Intermedia', '3.500–5.000', 'Está entre la 3.500 y la 5.000. Zona de rendimiento decreciente: cada palabra aporta poco por sí sola.'],
  8: ['Poco común', '5.000–10.000', 'Está entre la 5.000 y la 10.000. Aporta poco a tu comprensión general: vale si te importa a ti, no por frecuencia.'],
  9: ['Rara', '10.000–20.000', 'Está entre la 10.000 y la 20.000. Vocabulario de lector avanzado o de un tema específico.'],
  10: ['Nicho', 'más de 20.000', 'Más allá de la palabra 20.000: nicho, técnica o muy regional. Apréndela solo si te sirve a ti.'],
};

// Semáforo de respaldo por frecuencia absoluta: solo sin veredicto (usuario sin nivel). Mismo
// criterio que bandTier en levels.js de la webapp.
function bandTier(level) {
  if (level <= 4) return 'top1000';
  if (level === 5) return 'top2000';
  if (level <= 7) return 'top5000';
  return 'rare';
}

const VERDICT_LABEL = {
  deck_now: 'Vale la pena ahora',
  later: 'Mejor para después',
  no_card: 'No necesita carta',
};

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
}

// La oración donde cayó la selección. Es lo que la extensión aporta de verdad: el contexto es
// obligatorio en la metodología y nadie lo copia a mano.
function sentenceAround(range) {
  const node = range.startContainer;
  const text = (node.nodeType === Node.TEXT_NODE ? node.textContent : node.innerText) || '';
  if (!text.trim()) return '';

  const start = node.nodeType === Node.TEXT_NODE ? range.startOffset : 0;
  const end = node.nodeType === Node.TEXT_NODE ? range.endOffset : text.length;

  const before = text.slice(0, start);
  const after = text.slice(end);
  const left = Math.max(before.lastIndexOf('.'), before.lastIndexOf('?'), before.lastIndexOf('!'), before.lastIndexOf('\n'));
  const rightCandidates = [after.indexOf('.'), after.indexOf('?'), after.indexOf('!'), after.indexOf('\n')].filter((i) => i >= 0);
  const right = rightCandidates.length ? Math.min(...rightCandidates) : -1;

  const sentence = text.slice(left + 1, right >= 0 ? end + right + 1 : text.length);
  return sentence.trim().slice(0, 400);
}

function send(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({type, payload}, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error((res && res.error) || 'Algo falló.'));
      resolve(res.data);
    });
  });
}

function clearUI() {
  if (root) root.querySelectorAll('.coco-bubble, .coco-popover').forEach((el) => el.remove());
}

function place(el, rect) {
  // coordenadas de documento: el host es absolute, así que hay que sumar el scroll
  el.style.top = `${rect.bottom + window.scrollY + 8}px`;
  el.style.left = `${Math.max(8, rect.left + window.scrollX)}px`;
}

document.addEventListener('mouseup', (event) => {
  if (host && event.composedPath().includes(host)) return; // clic dentro de nuestra UI

  setTimeout(() => {
    const selection = window.getSelection();
    const word = selection ? selection.toString().trim() : '';
    if (!word || word.length > MAX_SELECTION) return clearUI();

    const range = selection.getRangeAt(0);
    lastSelection = {
      word,
      context: sentenceAround(range),
      url: location.href,
    };
    showBubble(range.getBoundingClientRect());
  }, 0);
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
  bubble.textContent = '¿Qué es?';
  bubble.addEventListener('click', () => openPopover(rect));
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
      <select class="coco-lang" title="Idioma en el que capturas" hidden></select>
      <button class="coco-close" title="Cerrar">×</button>
    </div>
    <div class="coco-body"><div class="coco-loading">Buscando…</div></div>
  `;
  root.appendChild(popover);
  place(popover, rect);

  popover.querySelector('.coco-term').textContent = lastSelection.word;
  popover.querySelector('.coco-close').addEventListener('click', clearUI);

  renderLanguages(popover);
  runSearch(popover);
}

function runSearch(popover) {
  popover.querySelector('.coco-body').innerHTML = '<div class="coco-loading">Buscando…</div>';
  send('search', lastSelection)
    .then((data) => renderResult(popover, data))
    .catch((error) => renderError(popover, error.message));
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
  const term = data.captured_term || {};
  const response = data.response || {};
  const gloss = response.short_gloss || {};
  const body = popover.querySelector('.coco-body');

  // Si el modelo analizó otra unidad (clic en "onda" dentro de "qué onda"), se dice aquí:
  // lo que se va a guardar es la locución, no lo que se seleccionó.
  const unit = term.term && term.term.toLowerCase() !== lastSelection.word.toLowerCase()
    ? `<div class="coco-notice">Se analiza <b>${escapeHtml(term.term)}</b></div>`
    : '';

  // ¿Qué tan común? ¿Vale mi tiempo ahora? El veredicto lo calcula el backend (CaptureVerdict)
  // cruzando la banda de frecuencia con tu nivel; aquí solo se pinta.
  const rec = term.recommendation || {};
  const level = LEVELS[term.frequency_level];
  const levelChip = level
    ? `<span class="coco-chip coco-chip--level ${rec.verdict ? '' : `coco-chip--band-${bandTier(term.frequency_level)}`}" tabindex="0" data-tip="${escapeHtml(`Nivel ${term.frequency_level} de 10 en frecuencia\n${level[2]}`)}">${level[0]} · ${level[1]}<span class="coco-tip-icon">ⓘ</span></span>`
    : '';
  const verdictChip = rec.verdict
    ? `<span class="coco-chip coco-chip--${rec.verdict}" title="${escapeHtml(rec.reason || '')}">${VERDICT_LABEL[rec.verdict]}</span>`
    : '';
  const reason = rec.reason ? `<div class="coco-reason">${escapeHtml(rec.reason)}</div>` : '';
  // el botón que el veredicto recomienda va resaltado; el otro queda disponible
  const primary = rec.verdict === 'deck_now' ? 'deck' : 'list';

  // Sin banda: se dice por qué (espejo de noBandReason en levels.js de la webapp).
  const noBand = term.frequency_level != null ? null
    : term.detected_case === 'unrecognizable' ? 'No reconocida · revisa la ortografía'
    : term.detected_case === 'other_language' ? `Otro idioma${term.other_language_name ? ` · ${term.other_language_name}` : ''}`
    : term.detected_case ? 'Nombre propio' : null;
  const noBandChip = noBand ? `<span class="coco-chip">${escapeHtml(noBand)}</span>` : '';
  // lo que no se reconoce o está en otro idioma no entra a la lista ni al mazo
  const capturable = !['unrecognizable', 'other_language'].includes(term.detected_case);

  // Con la deduplicación, volver a buscar algo que ya tenías devuelve esa misma entrada.
  const already = {
    learned: 'Ya está en tu mazo',
    on_list: 'Ya está en tu lista',
  }[term.state];

  body.innerHTML = `
    ${unit}
    <div class="coco-gloss">
      <div class="coco-translation">${escapeHtml(gloss.translation || term.translation || '')}</div>
      ${gloss.disambiguator ? `<div class="coco-disambiguator">${escapeHtml(gloss.disambiguator)}</div>` : ''}
    </div>
    ${levelChip || verdictChip || noBandChip ? `<div class="coco-chips">${levelChip}${noBandChip}${verdictChip}</div>` : ''}
    ${reason}
    <div class="coco-actions">
      ${!capturable ? '' : term.state === 'learned'
        ? `<div class="coco-saved">${already}</div>`
        : `<button class="coco-btn ${primary === 'deck' ? 'coco-btn--primary' : ''}" data-action="deck">Al mazo</button>
           ${term.state === 'on_list'
             ? `<span class="coco-saved">${already}</span>`
             : `<button class="coco-btn ${primary === 'list' ? 'coco-btn--primary' : ''}" data-action="list">A mi lista</button>`}`}
    </div>
    ${hasDetails(response) ? `
      <button class="coco-more" type="button" aria-expanded="false">Ver definición completa ▾</button>
      <div class="coco-details" hidden>
        <div class="coco-langs">
          <button class="coco-lang-btn coco-lang-btn--active" type="button" data-view="target">Meta</button>
          <button class="coco-lang-btn" type="button" data-view="native">Nativo</button>
        </div>
        <div class="coco-details-body">${renderDetails(response, 'target')}</div>
      </div>` : ''}
    <a class="coco-link" target="_blank" rel="noreferrer">Abrir en Coco ↗</a>
  `;

  // "Ver definición completa": se despliega aquí mismo. El popover sigue mínimo por defecto
  // (acordado con Paco); el detalle está a un clic sin salir de la página.
  const more = body.querySelector('.coco-more');
  if (more) {
    const details = body.querySelector('.coco-details');
    more.addEventListener('click', () => {
      details.hidden = !details.hidden;
      more.setAttribute('aria-expanded', String(!details.hidden));
      more.textContent = details.hidden ? 'Ver definición completa ▾' : 'Ocultar definición ▴';
    });
    body.querySelectorAll('.coco-lang-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('.coco-lang-btn').forEach((b) => b.classList.toggle('coco-lang-btn--active', b === btn));
        body.querySelector('.coco-details-body').innerHTML = renderDetails(response, btn.dataset.view);
      });
    });
  }

  // abre ESTA entrada en la webapp (antes llevaba a la lista, donde no está si no la agregaste)
  send('config').then(({webBase}) => {
    const link = body.querySelector('.coco-link');
    if (link) link.href = `${webBase}/terminos-capturados?id=${term.id}`;
  });

  body.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      body.querySelectorAll('.coco-btn').forEach((b) => (b.disabled = true));
      button.textContent = 'Guardando…';

      send(action === 'list' ? 'addToList' : 'toDeck', {termId: term.id})
        .then(() => renderSaved(body, action))
        .catch((error) => renderError(popover, error.message));
    });
  });
}

// La definición completa, en versión simplificada de ResultView.jsx de la webapp. view: 'target'
// (en el idioma que aprendes) | 'native'. Los ejemplos ya son pares oración/traducción: se pintan
// igual en las dos vistas.
function hasDetails(response) {
  return Boolean(
    (response.detected_case === 'target_language' && response.meaning) ||
    (response.detected_case === 'native_language' && (response.translation_options || []).length) ||
    (response.detected_case === 'other_language' && response.brief_meaning)
  );
}

function renderDetails(response, view) {
  if (response.detected_case === 'native_language') {
    return `<ol class="coco-options">${(response.translation_options || []).map((op) => `
      <li>
        <div class="coco-option-phrase">${escapeHtml(op.target_phrase)}</div>
        <div class="coco-muted">${escapeHtml(op.native_translation)}</div>
        <div class="coco-note">${escapeHtml(view === 'native' ? op.usage_note_native_lang : op.usage_note_target_lang)}</div>
      </li>`).join('')}</ol>`;
  }
  if (response.detected_case === 'other_language') {
    return `<p>${escapeHtml(response.brief_meaning)}</p>`;
  }

  const meaning = response.meaning || {};
  const target = meaning.target_language_version || {};
  const native = meaning.native_language_version || {};
  const v = view === 'native' ? native : target;
  const fallback = view === 'native' ? target : native;
  const pick = (field) => v[field] || fallback[field];
  const examples = target.example_sentences || native.example_sentences || [];

  return `
    <p class="coco-meaning">${escapeHtml(pick('primary_meaning') || '')}</p>
    ${pick('contextual_meaning') ? `
      <div class="coco-label">En este contexto</div>
      <p>${escapeHtml(pick('contextual_meaning'))}</p>
      ${pick('relation_to_primary') ? `<p class="coco-muted">${escapeHtml(pick('relation_to_primary'))}</p>` : ''}` : ''}
    ${examples.length ? `
      <div class="coco-label">Ejemplos</div>
      <ul class="coco-examples">${examples.map((ex) => `
        <li><div>${escapeHtml(ex.sentence)}</div><div class="coco-muted">${escapeHtml(ex.translation)}</div></li>`).join('')}
      </ul>` : ''}
  `;
}

function renderSaved(body, action) {
  const actions = body.querySelector('.coco-actions');
  actions.innerHTML = `<div class="coco-saved">${action === 'list' ? 'Guardado en tu lista' : 'Carta creada en tu mazo'}</div>`;
  setTimeout(clearUI, 1200);
}

function renderError(popover, message) {
  popover.querySelector('.coco-body').innerHTML = `<div class="coco-error">${escapeHtml(message)}</div>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

const CSS = `
:host { all: initial; }
.coco-bubble, .coco-popover {
  position: absolute;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  box-shadow: 0 8px 24px rgba(0,0,0,.28);
  border-radius: 10px;
}
.coco-bubble {
  background: #12b886; color: #fff; border: 0; cursor: pointer;
  font-size: 13px; font-weight: 600; padding: 7px 12px;
}
.coco-popover {
  background: #1d2129; color: #f2f4f7; width: 300px; padding: 12px 14px;
  font-size: 14px; line-height: 1.45;
}
.coco-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.coco-term { font-weight: 700; font-size: 15px; }
.coco-close { background: none; border: 0; color: #9aa4b2; font-size: 18px; cursor: pointer; line-height: 1; }
.coco-lang {
  margin-left: auto; background: #2b3140; color: #9aa4b2; border: 0; border-radius: 999px;
  padding: 3px 6px; font-size: 12px; max-width: 110px; cursor: pointer;
}
.coco-body { margin-top: 8px; }
.coco-loading, .coco-error { color: #9aa4b2; font-size: 13px; }
.coco-error { color: #ffa8a8; }
.coco-notice { font-size: 12px; color: #9aa4b2; margin-bottom: 6px; }
.coco-translation { font-weight: 600; }
.coco-disambiguator { color: #9aa4b2; font-size: 13px; }
.coco-actions { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.coco-btn {
  background: #2b3140; color: #f2f4f7; border: 0; border-radius: 8px;
  padding: 7px 11px; font-size: 13px; font-weight: 600; cursor: pointer;
}
.coco-btn--primary { background: #12b886; color: #08130f; }
.coco-btn:disabled { opacity: .6; cursor: default; }
.coco-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.coco-chip { background: rgba(137,141,146,.15); color: #ced4da; border-radius: 999px; padding: 3px 9px; font-size: 12px; font-weight: 600; }
.coco-chip--level { position: relative; cursor: help; outline: none; }
.coco-tip-icon { margin-left: 5px; opacity: .7; font-weight: 400; }
.coco-chip--level:hover::after, .coco-chip--level:focus::after {
  content: attr(data-tip); position: absolute; top: calc(100% + 6px); left: 0; z-index: 5; width: 240px;
  padding: 8px 10px; border-radius: 8px; background: #12161d; border: 1px solid #2b3140;
  box-shadow: 0 6px 18px rgba(0,0,0,.4); color: #f2f4f7; font-size: 12px; font-weight: 400;
  line-height: 1.4; white-space: pre-line;
}
.coco-chip--band-top1000, .coco-chip--deck_now { background: rgba(18,184,134,.3); color: #38d9a9; }
.coco-chip--band-top2000 { background: rgba(18,184,134,.14); color: #96f2d7; }
.coco-chip--band-top5000, .coco-chip--later { background: rgba(252,199,40,.2); color: #fcc728; }
.coco-chip--band-rare { background: rgba(247,103,7,.18); color: #ff8a4c; }
.coco-chip--no_card { background: rgba(137,141,146,.18); color: #adb5bd; }
.coco-reason { color: #9aa4b2; font-size: 12px; margin-top: 4px; }
.coco-saved { color: #12b886; font-size: 13px; font-weight: 600; }
.coco-link { display: inline-block; margin-top: 10px; color: #9aa4b2; font-size: 12px; }
.coco-more { display: block; margin-top: 12px; background: none; border: 0; padding: 0; color: #5f9dff; font-size: 13px; font-weight: 600; cursor: pointer; }
.coco-details { margin-top: 8px; max-height: 45vh; overflow-y: auto; border-top: 1px solid #2b3140; padding-top: 8px; font-size: 13px; }
.coco-details p { margin: 0 0 8px; }
.coco-langs { display: inline-flex; gap: 2px; background: #12161d; border-radius: 999px; padding: 2px; margin-bottom: 8px; }
.coco-lang-btn { background: none; border: 0; color: #9aa4b2; border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
.coco-lang-btn--active { background: #2b3140; color: #f2f4f7; }
.coco-meaning { color: #f2f4f7; }
.coco-label { color: #f59f00; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; margin: 10px 0 4px; }
.coco-muted { color: #9aa4b2; }
.coco-examples, .coco-options { margin: 0; padding-left: 18px; }
.coco-examples li, .coco-options li { margin-bottom: 6px; }
.coco-option-phrase { font-weight: 700; }
.coco-note { color: #ced4da; font-size: 12px; margin-top: 2px; }
`;
