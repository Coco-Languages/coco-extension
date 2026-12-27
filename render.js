// Render compartido del resultado del AI Dictionary: lo usan el popover de la página (content.js)
// y el buscador del ícono (popup.js). Un solo lugar para el HTML, los chips y el CSS.
// En el content script corre en el mundo aislado de la extensión: estas globales no tocan la página.

// Los textos viven en _locales/{es,en}/messages.json (chrome.i18n: sale en el idioma de Chrome,
// inglés si no es ni español ni inglés). Espejo de config/locales/*.yml en la app (coco).
function t(key, substitutions) {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

// Espejo de las bandas del prompt (app/services/ai_dictionary.rb, punto 7) y de DictionaryHelper
// en la app: [etiqueta, rango, tooltip]. La etiqueta es de frecuencia, no de importancia. El tooltip
// traduce la banda a "¿por qué me importa?" (curva de rendimiento decreciente: las primeras bandas
// valen muchísimo, las últimas casi nada).
function levelInfo(level) {
  if (!(level >= 1 && level <= 10)) return null;
  return [t(`level${level}Label`), t(`level${level}Range`), t(`level${level}Explain`)];
}

// Semáforo de respaldo por frecuencia absoluta: solo sin veredicto (usuario sin nivel). Mismo
// criterio que bandTier en levels.js de la webapp.
function bandTier(level) {
  if (level <= 4) return 'top1000';
  if (level === 5) return 'top2000';
  if (level <= 7) return 'top5000';
  return 'rare';
}

// Etiquetas de uso (punto 10 del prompt), espejo de UsageTags.jsx de la webapp. Vulgar y ofensivo
// van en rojo: son advertencias antes de usar el término.
const REGISTER_KEY = {
  colloquial: 'registerColloquial', slang: 'registerSlang', vulgar: 'registerVulgar', offensive: 'registerOffensive',
  non_standard: 'registerNonStandard',
  formal: 'registerFormal', literary: 'registerLiterary', technical: 'registerTechnical',
};

// Cuántos nativos entienden la acepción (no es frecuencia). Espejo de DictionaryHelper#understood_by_label:
// "muchos" o "pocos" siempre; "casi todos", solo si se sabe que la acepción no es común (sin la
// definición, como en la cabeza, no se muestra). Con región se mide entre los nativos de esa región
// ("en México, lo entiende la mayoría, no todos") y "casi todos" allí no lleva chip. Lo pinta understoodChip.
const UNDERSTOOD_KEY = {almost_all: 'understoodAlmostAll', many: 'understoodMany', few: 'understoodFew'};

const VERDICT_KEY = {deck_now: 'verdictDeckNow', later: 'verdictLater'};
// "Al mazo ya" tiene dos casos y la etiqueta dice cuál (espejo de DictionaryHelper#verdict_label).
const DECK_NOW_KIND_KEY = {gap: 'kindGap', next_level: 'kindNextLevel'};

function verdictLabel(rec) {
  const key = (rec.verdict === 'deck_now' && DECK_NOW_KIND_KEY[rec.kind]) || VERDICT_KEY[rec.verdict];
  return key ? t(key) : '';
}

// La búsqueda en dos tiempos: onHead(cabeza) en cuanto el servidor la tiene (gloss, banda), y la
// promesa se resuelve con la respuesta completa (la misma forma que send('search')). Va por un
// puerto y no por sendMessage porque llegan dos mensajes. En "¿cómo digo?" onHead se llama con cada opción.
//
// También mide cuánto tarda en verse algo útil y la respuesta entera (AiResponse#record_client_timing en
// la app): dos cuadros después de pintar. Con la pestaña oculta no hay cuadros: esa medida se descarta.
// onScreen() dice si esta búsqueda sigue a la vista: si se cerró la burbuja o la reemplazó otra, nadie
// vio la respuesta y tampoco se mide.
function searchStreaming(payload, onHead, onScreen) {
  const start = performance.now();
  const painted = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
    done(Number(((performance.now() - start) / 1000).toFixed(2))))));
  let first = null;
  const useful = ({response = {}, seen}) => Boolean((response.short_gloss || {}).translation ||
    (response.translation_options || []).length || (seen && seen.here));
  let hidden = document.hidden;
  document.addEventListener('visibilitychange', () => { hidden = true; }, {once: true});
  const measure = async (data) => {
    if (useful(data)) first = first || painted();
    if (data.partial || !data.response_id) return;
    const timing = {first_useful: await first, complete: await painted()};
    if (!hidden && onScreen()) send('searchTiming', {response_id: data.response_id, surface: ERROR_CONTEXT, ...timing}).catch(() => {});
  };
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({name: 'search'});
    port.onMessage.addListener((msg) => {
      if (msg.head) {
        const head = {...msg.head, partial: true};
        onHead(head);
        measure(head);
        return;
      }
      port.disconnect();
      if (msg.ok) { resolve(msg.data); measure(msg.data); } // quien llama pinta enseguida, antes del siguiente cuadro
      else reject(new Error(msg.error || t('genericError')));
    });
    port.onDisconnect.addListener(() => reject(new Error(t('genericError'))));
    port.postMessage(payload);
  });
}

// Errores de la extensión → Sentry, vía el servidor (POST /api/v1/client_errors, lo manda
// background.js): sin el SDK de Sentry (~80 KB) ni permiso para otro dominio. El servidor les pone
// source: extension, la versión y dónde pasó (popover o popup).
const ERROR_CONTEXT = location.protocol === 'chrome-extension:' ? 'popup' : 'popover';

function reportError(error) {
  try {
    chrome.runtime.sendMessage({type: 'reportError', payload: {message: error.message, stack: error.stack, context: ERROR_CONTEXT}},
      () => void chrome.runtime.lastError);
  } catch (_) {} // la extensión se recargó: ya no hay a quién avisar
}

// Los errores que atrapamos para mostrar un aviso: solo los bugs de nuestro código (TypeError,
// ReferenceError...). Los del API llegan como Error a secas y el servidor ya los reporta.
function reportBug(error) {
  if (error && error.stack && error.name && error.name !== 'Error') reportError(error);
}

// Los que nadie atrapa, solo si vienen de nuestros archivos (no de la página donde vive el popover).
const OUR_FILES = chrome.runtime.getURL('');
window.addEventListener('error', (event) => {
  if (event.error && String(event.filename || event.error.stack).includes(OUR_FILES)) reportError(event.error);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (reason && String(reason.stack).includes(OUR_FILES)) reportError(reason);
});

function send(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({type, payload}, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error((res && res.error) || t('genericError')));
      resolve(res.data);
    });
  });
}

// Pinta el resultado dentro de `body` y conecta sus botones.
//   searchedWord: lo que se buscó (para avisar si se analizó otra unidad, ej. "qué onda")
//   noContext: se buscó sin oración (avisa que el sentido puede no ser el buscado)
//   onSaved(action): tras guardar en la lista o el mazo (el popover se cierra; el popup no)
//   onChange(data, termId): la entrada termId cambió (lista, mazo, nota, otro sentido): se recuerda
//   onError(message)
//   data.partial: es solo la cabeza de una búsqueda en dos tiempos (searchStreaming): gloss, etiquetas
//   y banda, sin botones; el resto llega con la respuesta completa. En "¿cómo digo?" llega con las
//   opciones escritas hasta ahora, y otra vez con cada una
// onSearch(word, context): abre una opción de "¿cómo digo?" como búsqueda normal (la pinta quien llama).
// lo buscado sin signos en los extremos: espejo de CaptureSearch.normalized_term en la app
function normalizedTerm(text) {
  return String(text || '').trim().replace(/^[¿¡"'«“\s]+|[?!.,;:"'»”\s]+$/g, '');
}

// yourSentence: la oración con la que buscaste, arriba (solo el popup: en la página ya está a la vista)
function renderResultInto(body, data, {searchedWord, noContext, yourSentence, onSaved, onChange, onError, onSearch}) {
  speakLang = (data.language_codes || {}).target || '';
  wireSpeak(body);
  const term = data.captured_term || {};
  const response = data.response || {};
  const gloss = response.short_gloss || {};
  // La acepción del diccionario de Coco (null en servidores viejos). Espejo de
  // app/views/dictionary/_sense.html.erb en Coco-Languages/coco.
  const sense = data.sense || null;
  // el selector de la definición dice cada idioma en el suyo ("Español · English · Both"), como la
  // app (dictionary/_lang_toggle); un servidor viejo sin language_names deja "Target / Native"
  const langNames = data.language_names || {};
  // la definición arranca en "Ambos": el idioma meta arriba y tu traducción debajo, como el gloss
  // (Michael, 2026-11-08; antes solo el meta)
  const examples = (sense && sense.examples) || [];

  // Si el modelo analizó otra unidad (clic en "onda" dentro de "qué onda"), se dice aquí:
  // lo que se va a guardar es la locución, no lo que se seleccionó. Si es una forma de un lema
  // ("corriste" → "correr"), la entrada es el lema con la forma entre paréntesis, como en la app:
  // "correr (corriste)" (_term_head en Coco-Languages/coco).
  const differs = term.term && term.term.toLowerCase() !== String(searchedWord || '').trim().toLowerCase();
  const form = term.form || String(searchedWord || '').trim();
  // y lo que quiere decir esa forma aquí: "ir (fui · I went)"; el gloss es del lema
  const formTranslation = term.form ? term.form_translation : response.form_translation;
  // seen (TermSummary.seen en la app): una palabra va entre paréntesis (form); una frase, en su propia
  // línea con su traducción (here): "had his car stolen / le robaron el coche". Un servidor viejo no lo
  // manda: ahí, como antes
  const seen = data.seen || {form: differs && !response.analyzed_unit ? form : null, form_translation: formTranslation};
  const formText = seen.form_translation ? `${seen.form} · ${seen.form_translation}` : seen.form;
  const here = seen.here ? `<div class="coco-here">
      <div class="coco-label">${t('here')}</div>
      ${seen.here.text ? `<div class="coco-here-text">${escapeHtml(seen.here.text)}</div>` : ''}
      <div class="coco-here-translation">${escapeHtml(seen.here.translation)}</div>
    </div>` : '';
  // la palabra va siempre arriba, como en la app; la forma entre paréntesis solo si difiere
  const headword = term.term
    ? `<div class="coco-headword">${escapeHtml(term.term)}${seen.form
      ? ` <span class="coco-headword-form">(${escapeHtml(formText)})</span>` : ''}${
      response.detected_case === 'native_language' ? '' : speakButton(term.term)}</div>`
    : '';
  // solo si la unidad analizada difiere de lo buscado, ignorando signos y mayúsculas en los extremos,
  // como terms/show en la app; antes bastaba con que la entrada difiriera de la selección cruda y
  // salía "Se analiza threads" buscando "threads" (Michael, 2026-11-06)
  const searched = normalizedTerm(searchedWord);
  const analyzed = String(response.analyzed_unit || '').trim();
  // si la línea de arriba ya enseña lo buscado dentro de su frase, no se repite
  const shown = Boolean(seen.here && seen.here.text && seen.here.text.toLowerCase().includes(searched.toLowerCase()));
  const unit = searched && analyzed && !shown && searched.toLowerCase() !== analyzed.toLowerCase()
    ? `<div class="coco-notice">${t('analyzing', `<b>${escapeHtml(term.term)}</b>`)}</div>` : '';
  // Sin oración la IA da el sentido más común (o cae en tu entrada de antes): puede no ser el buscado.
  // Espejo de app/views/dictionary/_no_context_note.html.erb en Coco-Languages/coco.
  const noContextNote = noContext && response.detected_case === 'target_language'
    ? `<div class="coco-notice">${escapeHtml(t('noContext'))}</div>`
    : '';

  // ¿Qué tan común? ¿Vale mi tiempo ahora? El veredicto lo calcula el backend (CaptureVerdict)
  // cruzando la banda de frecuencia con tu nivel; aquí solo se pinta.
  // "¿Cómo digo?": cada opción lleva su banda y su "+ Carta" (renderDetails).
  // Aquí no hay banda ni "al mazo": eran solo de la primera opción. Igual que terms/show en la app;
  // las entradas viejas que ya estaban en la lista conservan sus botones.
  const native = response.detected_case === 'native_language';
  const optionsOnly = native && term.state !== 'on_list';
  // ya es carta: "Hueco en tu mapa" / "Para después" ya no dicen nada (el backend tampoco lo manda)
  const rec = native || term.state === 'learned' ? {} : term.recommendation || {};
  const level = native ? null : levelInfo(term.frequency_level);
  const levelChip = level
    ? `<span class="coco-chip coco-chip--level ${rec.verdict ? '' : `coco-chip--band-${bandTier(term.frequency_level)}`}" tabindex="0" data-tip="${escapeHtml(`${t('levelTip', String(term.frequency_level))}\n${level[2]}`)}">${level[0]} · ${level[1]}<span class="coco-tip-icon">ⓘ</span></span>`
    : '';
  // la razón va en el tooltip del chip (el chip ya la dice en corto); sin veredicto, la razón es
  // lo que hay que hacer ("Fija tu nivel…") y esa sí se ve. Igual que _level_badge en la app.
  const verdictChip = rec.verdict
    ? `<span class="coco-chip coco-chip--verdict coco-chip--${rec.verdict}" tabindex="0" data-tip="${escapeHtml(rec.reason || '')}">${verdictLabel(rec)}</span>`
    : '';
  const reason = rec.reason && !rec.verdict ? `<div class="coco-reason">${escapeHtml(rec.reason)}</div>` : '';
  // el botón que el veredicto recomienda va resaltado; el otro queda disponible
  const primary = rec.verdict === 'deck_now' ? 'deck' : 'list';

  // Sin banda: se dice por qué (espejo de noBandReason en levels.js de la webapp).
  const noBand = native || term.frequency_level != null ? null
    : term.detected_case === 'unrecognizable' ? t('noBandUnrecognizable')
    : term.detected_case === 'other_language' ? `${t('noBandOtherLanguage')}${term.other_language_name ? ` · ${term.other_language_name}` : ''}`
    : term.detected_case ? t('noBandProperNoun') : null;
  const noBandChip = noBand ? `<span class="coco-chip">${escapeHtml(noBand)}</span>` : '';
  // lo que no se reconoce o está en otro idioma no entra a la lista ni al mazo
  const capturable = !['unrecognizable', 'other_language'].includes(term.detected_case) && !optionsOnly;

  // Con la deduplicación, volver a buscar algo que ya tenías devuelve esa misma entrada.
  const already = {
    learned: t('alreadyInDeck'),
    on_list: t('alreadyOnList'),
  }[term.state];

  // todos los registros ("no mames": vulgar, slang), la advertencia más importante primero;
  // servidores viejos mandan solo `register`
  const registers = term.registers || (term.register ? [term.register] : []);
  // en "¿cómo digo?" las advertencias van en cada opción (eran las de la primera)
  const usage = native ? '' : [
    ...registers.filter((r) => REGISTER_KEY[r]).map((r) =>
      `<span class="coco-chip ${['vulgar', 'offensive'].includes(r) ? 'coco-chip--warning' : ''}">${t(REGISTER_KEY[r])}</span>`),
    term.region ? `<span class="coco-chip coco-chip--region">📍 ${escapeHtml(term.region)}</span>` : '',
    // en "¿cómo digo?" la cabeza es una palabra de tu idioma: ahí no va
    response.detected_case === 'native_language' ? '' : understoodChip(response, term.region || response.region),
  ].join('');

  // Tu oración, con la búsqueda: es lo que escribiste tú (puede tener errores), no parte de la entrada.
  // Espejo de app/views/terms/_your_sentence.html.erb en Coco-Languages/coco (Michael, 2026-11-06 y 09).
  const sentenceLine = yourSentence
    ? `<div class="coco-your-sentence"><span class="coco-your-sentence-label">${escapeHtml(t('yourSentence'))}</span> “${escapeHtml(yourSentence)}”${speakButton(yourSentence)}</div>`
    : '';
  // Idioma de lectura por defecto: el meta, en la definición y en "¿cómo digo?"; la otra pestaña es
  // "Bilingüe", sin pestaña de solo tu idioma (Michael y Paco, 2026-12-17). Igual que terms/show en la app.
  const startView = 'target';

  // en la cabeza en vivo todavía no funciona: aparta su lugar
  const langToggle = `
    <div class="coco-langs ${data.partial ? 'coco-pending' : ''}">
      ${[['target', langNames.target || t('viewTarget')], ['both', t('viewBoth')]]
        .map(([view, label]) => `<button class="coco-lang-btn ${view === startView ? 'coco-lang-btn--active' : ''}" type="button" data-view="${view}">${escapeHtml(label)}</button>`).join('')}
    </div>`;

  const head = `
    ${headword}
    ${sentenceLine}
    ${unit}
    ${noContextNote}
    ${here}
    <div class="coco-gloss">
      ${native ? '' : `<div class="coco-translation">${escapeHtml(gloss.translation || term.translation || '')}</div>
      ${gloss.disambiguator ? `<div class="coco-disambiguator">${escapeHtml(gloss.disambiguator)}</div>` : ''}`}
      ${usage ? `<div class="coco-usage">${usage}</div>` : ''}
    </div>
    ${levelChip || verdictChip || noBandChip ? `<div class="coco-chips">${levelChip}${noBandChip}${verdictChip}</div>` : ''}
    ${reason}`;

  // Una respuesta que llega entera (reciclada, acepción reusada) se pinta toda al instante: la pausa de
  // 1 s que tenía se quitó, la velocidad importa más (Michael, 2026-12-25). Igual en la app.
  if (data.partial) {
    // "¿cómo digo?": las opciones escritas hasta ahora, con el lugar de lo que falta ya apartado (acciones,
    // idiomas, botones): al llegar la respuesta completa nada se mueve
    const options = native ? response.translation_options || [] : [];
    // qué falta, según lo que ya se ve: el detalle de la última opción o quizá otra; con gloss, el matiz
    const waiting = options.length
      ? (options[options.length - 1].usage_note_target_lang ? 'lookingForMore' : 'optionDetailsComing')
      : gloss.translation ? 'nuanceComing' : 'searching';
    body.innerHTML = `${head}
      ${options.length ? `<div class="coco-actions"></div>
        <div class="coco-details">${langToggle}<div class="coco-details-body">${renderDetails(response, startView, {}, true)}</div></div>` : ''}
      <div class="coco-loading coco-nuance">${t(waiting)}</div>`;
    return;
  }

  body.innerHTML = `
    ${head}
    ${sense && sense.only_sense ? `<div class="coco-notice">${t('onlySense')}</div>` : ''}
    <div class="coco-actions">
      ${!capturable ? '' : term.state === 'learned'
        ? `<div class="coco-saved">${already}</div>`
        : `<button class="coco-btn ${primary === 'deck' ? 'coco-btn--primary' : ''}" data-action="deck">${t('toDeck')}</button>
           ${term.state === 'on_list'
             ? `<span class="coco-saved">${already}</span>`
             : `<button class="coco-btn ${primary === 'list' ? 'coco-btn--primary' : ''}" data-action="list">${t('toList')}</button>`}`}
    </div>
    ${capturable ? `<div class="coco-mynote-box">${noteHtml(term.note)}</div>` : ''}
    ${hasDetails(response) || examples.length ? `
      <div class="coco-details">
        ${langToggle}
        <div class="coco-details-body">${renderDetails(response, startView, term)}</div>
        ${renderExamples(examples)}
      </div>` : ''}
    <div class="coco-foot">
      <a class="coco-link" target="_blank" rel="noreferrer">${t('openInCoco')}</a>
      <span class="coco-foot-off">
        <button class="coco-report-open" type="button">${t('reportOpen')}</button>
        ${sense && sense.rejectable ? `<button class="coco-other-sense" type="button">${t('otherSense')}</button>` : ''}
      </span>
    </div>
    <div class="coco-report" hidden>
      <textarea class="coco-report-note" rows="2" placeholder="${escapeHtml(t('reportPlaceholder'))}"></textarea>
      <button class="coco-btn" type="button" data-report-send>${t('reportSend')}</button>
    </div>
  `;

  // La definición completa (el matiz) va siempre a la vista debajo de los botones, sin pliegue ni
  // scroll propio: se lee con el scroll de la página (Michael, 2026-11-04). Igual que terms/show.
  if (body.querySelector('.coco-details')) {
    body.querySelectorAll('.coco-lang-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('.coco-lang-btn').forEach((b) => b.classList.toggle('coco-lang-btn--active', b === btn));
        body.querySelector('.coco-details-body').innerHTML = renderDetails(response, btn.dataset.view, term);
      });
    });
  }

  wireCardEdit(body);

  // "¿Cómo digo?": "+ Carta" abre las cartas de esa opción (con tu oración / solo la frase) y eliges
  // una antes de crearla (Michael, 12/11; sin IA, FlashcardCandidates); "Ver entrada" la abre como
  // búsqueda normal, con tu oración en el idioma meta.
  const rerender = () => renderResultInto(body, data, {searchedWord, noContext, yourSentence, onSaved, onChange, onError, onSearch});
  const failed = (error) => { reportBug(error); if (onError) onError(error.message); };
  const detailsBody = body.querySelector('.coco-details-body');
  if (detailsBody) {
    detailsBody.addEventListener('click', (event) => {
      const cardButton = event.target.closest('[data-option-card]');
      if (cardButton) {
        const index = Number(cardButton.dataset.optionCard);
        const op = (response.translation_options || [])[index];
        cardButton.disabled = true;
        send('cardCandidates', {termId: term.id, option: index, responseId: data.response_id})
          .then((cards) => {
            pickCard(body, op.target_phrase, cards, term.id, (created) => {
              term.options_in_deck = [...(term.options_in_deck || []), op.target_phrase];
              term.state = 'learned';
              rerender();
              // la carta creada, bajo su opción
              const row = body.querySelectorAll('.coco-options > li')[index];
              const head = row && row.querySelector('.coco-option-head');
              if (head) head.insertAdjacentHTML('afterend', cardPreviewHtml(created && created.flashcard));
              celebrate(body, t('savedToDeck'));
              if (onChange) onChange(data, term.id);
            }, failed, rerender);
          })
          .catch((error) => { cardButton.disabled = false; failed(error); });
        return;
      }
      const button = event.target.closest('[data-option]');
      if (!button || !onSearch) return;
      const op = (response.translation_options || [])[Number(button.dataset.option)];
      if (op) onSearch(op.target_phrase, op.sentence_in_target || '');
    });
  }

  // abre ESTA entrada en la webapp (antes llevaba a la lista, donde no está si no la agregaste), en la
  // búsqueda que se ve: la entrada puede tener otras, con otra oración
  send('config').then(({webBase}) => {
    const link = body.querySelector('.coco-link');
    if (link) link.href = `${webBase}/terminos/${term.id}${data.response_id ? `?respuesta=${data.response_id}` : ''}`;
  });

  // "¿No es este sentido?": se reusó una acepción guardada que no corresponde. Se busca de nuevo con
  // la llamada completa (acepción nueva) y se repinta aquí mismo.
  const otherSense = body.querySelector('.coco-other-sense');
  if (otherSense) {
    otherSense.addEventListener('click', () => {
      otherSense.disabled = true;
      otherSense.textContent = t('searchingOtherSense');
      // la respuesta que se ve, no la última de la entrada (revisión de Michael a coco#90)
      send('otherSense', {termId: term.id, responseId: data.response_id})
        .then((fresh) => {
          renderResultInto(body, fresh, {searchedWord, noContext, yourSentence, onSaved, onChange, onError, onSearch});
          if (onChange) onChange(fresh, term.id);
        })
        .catch((error) => { reportBug(error); if (onError) onError(error.message); });
    });
  }

  // "¿Algo raro?": abajo y discreto, como en la app (reports/_form). Guarda un Report con lo que se
  // vio; Michael lo revisa en /admin/busquedas.
  const reportOpen = body.querySelector('.coco-report-open');
  const report = body.querySelector('.coco-report');
  reportOpen.addEventListener('click', () => {
    report.hidden = !report.hidden;
    if (!report.hidden) report.querySelector('textarea').focus();
  });
  report.querySelector('[data-report-send]').addEventListener('click', (event) => {
    event.target.disabled = true;
    send('report', {termId: term.id, responseId: data.response_id, note: report.querySelector('textarea').value})
      .then(() => {
        reportOpen.remove();
        report.outerHTML = `<div class="coco-report-thanks">${t('reportThanks')}</div>`;
      })
      .catch((error) => { reportBug(error); if (onError) onError(error.message); });
  });

  // Tu nota sobre la entrada: a un toque se abre para escribir; se guarda en el servidor.
  const noteBox = body.querySelector('.coco-mynote-box');
  if (noteBox) wireNote(noteBox, term, () => onChange && onChange(data, term.id));

  body.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      body.querySelectorAll('.coco-btn').forEach((b) => (b.disabled = true));

      // después de guardar: la confirmación (y la carta creada), y el diccionario vuelve a vacío
      const saved = (created) => {
        term.state = action === 'list' ? 'on_list' : 'learned';
        // al mazo: se vuelve a pintar como entrada en el mazo (sin veredicto, la banda con su color)
        if (action !== 'list') rerender();
        body.querySelector('.coco-actions').innerHTML =
          `<div class="coco-saved">${action === 'list' ? t('savedToList') : t('savedToDeck')}</div>
           ${action === 'list' ? '' : cardPreviewHtml(created && created.flashcard)}`;
        celebrate(body, action === 'list' ? t('savedToList') : t('savedToDeck'));
        // onSaved deja el diccionario vacío (y olvida la última búsqueda): onChange la recordaría
        // con la carrera de por medio, así que va uno u otro
        if (onSaved) onSaved(action, data);
        else if (onChange) onChange(data, term.id);
      };

      if (action === 'list') {
        button.textContent = t('saving');
        send('addToList', {termId: term.id}).then(saved).catch(failed);
        return;
      }
      // al mazo: eliges la carta antes de crearla (Michael, 12/11: ver y pensar la carta también enseña)
      send('cardCandidates', {termId: term.id, responseId: data.response_id})
        .then((cards) => pickCard(body, term.term, cards, term.id, saved, failed, rerender))
        .catch(failed);
    });
  });
}

// Elegir la carta, en una vista propia (Michael, 12/11): "← término", y cada candidata es un botón
// con su tipo, frente y reverso, como en la app (cards/new). Al tocar una se crea y `done(created)`
// recibe la carta creada; "←" vuelve a la entrada (`back`).
// En "¿cómo digo?" (candidatas con `option`) el tipo se dice por lo que lleva: con tu oración / solo la frase.
const CARD_TYPE_LABELS = {definition: 'cardTypeDefinition', term_translation: 'cardTypeTranslation', phrase_translation: 'cardTypePhrase'};

function cardLabel(card) {
  if (card.option != null) return t(card.card_type === 'phrase_translation' ? 'cardWithSentence' : 'cardJustPhrase');
  return t(CARD_TYPE_LABELS[card.card_type] || 'cardTypeTranslation');
}

// Líneas del campo: una Definición lleva el significado completo y tiene que verse entera (como cards/new en la web)
const inputRows = (text) => Math.max(2, Math.floor(text.length / 40) + 1);

function pickCard(body, title, cards, termId, done, failed, back) {
  body.innerHTML = `
    <button class="coco-pick-back" type="button">← ${escapeHtml(title)}</button>
    <div class="coco-cardpick">
      <div class="coco-label">${t('pickCard')}</div>
      ${cards.length ? cards.map((card, i) => `
        <div class="coco-cardopt" data-pick="${i}">
          <span class="coco-card-label">${escapeHtml(cardLabel(card))}</span>
          <textarea class="coco-card-input coco-cardopt-front" rows="${inputRows(card.front)}">${escapeHtml(card.front)}</textarea>
          <textarea class="coco-card-input coco-cardopt-back" rows="1">${escapeHtml(card.back)}</textarea>
          <button class="coco-btn coco-btn--primary coco-cardopt-add" type="button">${t('cardAddThis')}</button>
        </div>`).join('') : `<div class="coco-muted">${t('noCardMaterial')}</div>`}
    </div>`;
  body.querySelector('.coco-pick-back').addEventListener('click', back);
  // editable antes de crearla, como en la app (cards/new): lo que escribas es lo que se crea
  body.querySelectorAll('[data-pick]').forEach((option) => {
    const add = option.querySelector('.coco-cardopt-add');
    add.addEventListener('click', () => {
      const front = option.querySelector('.coco-cardopt-front').value.trim();
      const back = option.querySelector('.coco-cardopt-back').value.trim();
      if (!front || !back) return;
      body.querySelectorAll('button').forEach((b) => (b.disabled = true));
      option.classList.add('coco-cardopt--saving');
      add.textContent = t('cardAdding');
      send('createCard', {termId, card: {...cards[Number(option.dataset.pick)], front, back}})
        .then(done)
        .catch((error) => {
          body.querySelectorAll('button').forEach((b) => (b.disabled = false));
          option.classList.remove('coco-cardopt--saving');
          add.textContent = t('cardAddThis');
          failed(error);
        });
    });
  });
}

// La confirmación de que se guardó (Michael, 12/11: "como un flash de Rails, con una animacioncita"):
// un aviso arriba que entra y se va solo, y la carta nueva hace "pop" y se trae a la vista.
function celebrate(body, text) {
  body.querySelector('.coco-toast')?.remove();
  body.insertAdjacentHTML('afterbegin', `<div class="coco-toast" role="status">✓ ${escapeHtml(text)}</div>`);
  const toast = body.querySelector('.coco-toast');
  setTimeout(() => toast.classList.add('coco-toast--out'), 2200);
  setTimeout(() => toast.remove(), 2600);
  const card = body.querySelector('.coco-card-preview');
  if (card) {
    card.classList.add('coco-card-preview--new');
    card.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  }
}

// La carta recién creada: frente → reverso, como se verá al estudiar. Espejo del aviso de
// cards.create.notice en Coco-Languages/coco ("frente" → "reverso").
function cardPreviewHtml(card) {
  if (!card || !card.front) return '';
  return `<div class="coco-card-preview" data-card-id="${escapeHtml(String(card.id || ''))}">
    <div class="coco-card-side"><span class="coco-card-label">${t('cardFront')}</span><span class="coco-card-text" data-side="front">${escapeHtml(card.front)}</span></div>
    <div class="coco-card-side"><span class="coco-card-label">${t('cardBack')}</span><span class="coco-card-text" data-side="back">${escapeHtml(card.back)}</span></div>
    ${card.id ? `<div class="coco-card-tools"><button class="coco-card-edit" type="button">${t('cardEdit')}</button></div>` : ''}
  </div>`;
}

// Editar o borrar la carta recién creada, ahí mismo (como "Editar carta" en la app). Va por
// delegación en el contenedor: el popup copia la carta como HTML al vaciar el diccionario
// (resetAfterSave), y así sigue funcionando. Una sola vez por contenedor.
function wireCardEdit(body) {
  if (body.dataset.cocoCardEdit) return;
  body.dataset.cocoCardEdit = '1';
  body.addEventListener('click', (event) => {
    const preview = event.target.closest('.coco-card-preview');
    if (!preview || !preview.dataset.cardId) return;
    const cardId = preview.dataset.cardId;
    const text = (side) => preview.querySelector(`[data-side="${side}"]`);

    if (event.target.closest('.coco-card-edit')) {
      preview.dataset.front = text('front').textContent;
      preview.dataset.back = text('back').textContent;
      preview.classList.add('coco-card-preview--editing'); // el popover no se cierra solo mientras editas
      ['front', 'back'].forEach((side) => {
        text(side).innerHTML = `<textarea class="coco-card-input" rows="${inputRows(preview.dataset[side])}">${escapeHtml(preview.dataset[side])}</textarea>`;
      });
      preview.querySelector('.coco-card-tools').innerHTML = `
        <button class="coco-btn coco-btn--primary coco-card-save" type="button">${t('cardSave')}</button>
        <button class="coco-card-cancel" type="button">${t('cardCancel')}</button>
        <button class="coco-card-delete" type="button">${t('cardDelete')}</button>`;
      text('front').querySelector('textarea').focus();
      return;
    }

    const close = (front, back) => {
      preview.classList.remove('coco-card-preview--editing');
      text('front').textContent = front;
      text('back').textContent = back;
      preview.querySelector('.coco-card-tools').innerHTML = `<button class="coco-card-edit" type="button">${t('cardEdit')}</button>`;
    };
    const fail = (error) => {
      reportBug(error);
      preview.querySelectorAll('button').forEach((b) => (b.disabled = false));
      preview.querySelector('.coco-card-error')?.remove();
      preview.insertAdjacentHTML('beforeend', `<div class="coco-error coco-card-error">${escapeHtml(error.message || error)}</div>`);
    };

    if (event.target.closest('.coco-card-cancel')) return close(preview.dataset.front, preview.dataset.back);

    if (event.target.closest('.coco-card-save')) {
      const [front, back] = ['front', 'back'].map((side) => text(side).querySelector('textarea').value.trim());
      if (!front || !back) return;
      preview.querySelectorAll('button').forEach((b) => (b.disabled = true));
      send('updateCard', {cardId, front, back})
        .then(({flashcard}) => { close(flashcard.front, flashcard.back); celebrate(body, t('cardSaved')); })
        .catch(fail);
      return;
    }

    const del = event.target.closest('.coco-card-delete');
    if (del) {
      // dos toques, sin confirm(): un diálogo del navegador bloquearía la página
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = t('cardDeleteConfirm');
        del.classList.add('coco-card-delete--armed');
        return;
      }
      preview.querySelectorAll('button').forEach((b) => (b.disabled = true));
      send('deleteCard', {cardId})
        .then(() => {
          preview.outerHTML = `<div class="coco-notice coco-card-deleted">${t('cardDeleted')}</div>`;
          body.querySelector('.coco-saved')?.remove();
        })
        .catch(fail);
    }
  });
}

// Tu nota sobre esta entrada (sale en el dorso de todas sus cartas): una línea si la hay; si no,
// un enlace discreto. Espejo de app/views/terms/_note.html.erb en Coco-Languages/coco.
function noteHtml(note) {
  return `<button class="coco-mynote" type="button">
    ${note ? `<span class="coco-mynote-text">${escapeHtml(note)}</span>` : ''}
    <span class="coco-mynote-action">${t(note ? 'noteEdit' : 'noteAdd')}</span>
  </button>`;
}

function wireNote(box, term, onChange) {
  box.querySelector('.coco-mynote').addEventListener('click', () => {
    box.innerHTML = `
      <textarea class="coco-mynote-input" rows="2" placeholder="${escapeHtml(t('notePlaceholder'))}">${escapeHtml(term.note || '')}</textarea>
      <button class="coco-btn coco-btn--primary coco-mynote-save" type="button">${t('noteSave')}</button>`;
    const input = box.querySelector('.coco-mynote-input');
    input.focus();
    box.querySelector('.coco-mynote-save').addEventListener('click', (event) => {
      event.target.disabled = true;
      send('saveNote', {termId: term.id, note: input.value, was: term.note || ''})
        .then(({captured_term: saved}) => {
          term.note = saved ? saved.note : input.value.trim() || null;
          box.innerHTML = noteHtml(term.note);
          wireNote(box, term, onChange);
          if (onChange) onChange();
        })
        .catch(() => { event.target.disabled = false; });
    });
  });
}

// La definición completa, en versión simplificada de ResultView.jsx de la webapp. view: 'target'
// (en el idioma que aprendes) | 'native'. Los ejemplos ya son pares oración/traducción: se pintan
// igual en las dos vistas.
// La banda, los registros (menos "neutral") y la región de una opción de "¿cómo digo?".
function optionChips(op) {
  const level = levelInfo(op.frequency_level);
  const chips = [
    // su lectura más común no es lo que quieres decir: va al final (AiDictionary.rank_options en la app)
    op.fit === 'loose' ? `<span class="coco-chip coco-chip--warning">${escapeHtml(t('looseFit'))}</span>` : '',
    level ? `<span class="coco-chip coco-chip--level coco-chip--band-${bandTier(op.frequency_level)}" tabindex="0" data-tip="${escapeHtml(`${t('levelTip', String(op.frequency_level))}\n${level[2]}`)}">${level[0]} · ${level[1]}</span>` : '',
    ...(op.registers || []).filter((r) => REGISTER_KEY[r] && r !== 'neutral').map((r) =>
      `<span class="coco-chip ${['vulgar', 'offensive'].includes(r) ? 'coco-chip--warning' : ''}">${t(REGISTER_KEY[r])}</span>`),
    op.region ? `<span class="coco-chip coco-chip--region">📍 ${escapeHtml(op.region)}</span>` : '',
  ].join('');
  return chips ? `<div class="coco-chips coco-option-chips">${chips}</div>` : '';
}

function hasDetails(response) {
  return Boolean(
    (response.detected_case === 'target_language' && response.meaning) ||
    (response.detected_case === 'native_language' && (response.translation_options || []).length) ||
    (response.detected_case === 'other_language' && response.brief_meaning)
  );
}

// live: "¿cómo digo?" a medida que se escribe; los botones llegan al final, con su lugar apartado
function renderDetails(response, view, term = {}, live = false) {
  if (response.detected_case === 'native_language') {
    // cada opción es su propia fila: su banda, sus advertencias, "+ Carta" (directo al mazo: con
    // oración, tu oración al frente y la misma en meta al dorso) y, más abajo y discreto, "Ver entrada"
    // (la búsqueda normal, para profundizar). Tu oración en meta se ve en cualquier idioma de lectura.
    // Espejo de app/views/dictionary/_result.html.erb en Coco-Languages/coco.
    const inDeck = term.options_in_deck || [];
    return `<ol class="coco-options">${(response.translation_options || []).map((op, i) => `
      <li>
        <div class="coco-option-head">
          <span class="coco-option-phrase">${escapeHtml(op.target_phrase)}${speakButton(op.target_phrase)}</span>
          ${live ? `<span class="coco-option-card coco-pending">${t('toDeck')}</span>` : !term.id || !op.target_phrase ? '' : inDeck.includes(op.target_phrase)
            ? `<span class="coco-option-card coco-option-card--done">${t('optionInDeck')}</span>`
            : `<button class="coco-option-card" type="button" data-option-card="${i}">${t('toDeck')}</button>`}
        </div>
        <div class="coco-muted">${escapeHtml(op.native_translation || '')}</div>
        ${optionChips(op)}
        ${op.sentence_in_target ? `<div class="coco-option-sentence">“${escapeHtml(op.sentence_in_target)}”${speakButton(op.sentence_in_target)}</div>` : ''}
        ${!op.usage_note_target_lang && !op.usage_note_native_lang ? '' : `<div class="coco-note">${view === 'both'
          ? `${escapeHtml(op.usage_note_target_lang)}<br><span class="coco-muted">${escapeHtml(op.usage_note_native_lang)}</span>`
          : escapeHtml(view === 'native' ? op.usage_note_native_lang : op.usage_note_target_lang)}</div>`}
        ${live ? `<span class="coco-option-open coco-pending">${t('openOption')} →</span>` : `<button class="coco-option-open" type="button" data-option="${i}">${t('openOption')} →</button>`}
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
  // "ambos" (como la app): el idioma meta y debajo, atenuado, el nativo
  const pick = (field) => view === 'both'
    ? [target[field], native[field]].filter(Boolean).map(escapeHtml).join('<br><span class="coco-muted">') +
      (target[field] && native[field] ? '</span>' : '')
    : escapeHtml(v[field] || fallback[field] || '');
  // la nota de la oración: en "ambos" se ve la que haya; en la vista de un solo idioma, solo la de ese idioma,
  // sin fallback al otro (como la app)
  const note = view === 'both' || v.contextual_meaning ? pick('contextual_meaning') : '';
  const examples = target.example_sentences || native.example_sentences || [];

  return `
    <p class="coco-meaning">${pick('primary_meaning')}</p>
    ${pick('base_meaning') ? `
      <div class="coco-label">${t('baseMeaning')}</div>
      <p class="coco-muted">${pick('base_meaning')}</p>${pick('base_connection') ? `
      <div class="coco-label">${t('baseConnection')}</div>
      <p class="coco-muted">${pick('base_connection')}</p>` : ''}` : ''}
    ${note ? `
      <div class="coco-label">${t('inContext')}</div>
      <p>${note}</p>` : ''}
    ${examples.length ? `
      <div class="coco-label">${t('examples')}</div>
      <ul class="coco-examples">${examples.map((ex) => `
        <li><div>${escapeHtml(ex.sentence)}${speakButton(ex.sentence)}</div><div class="coco-muted">${escapeHtml(ex.translation)}</div></li>`).join('')}
      </ul>` : ''}
  `;
}

// Cuántos nativos lo entienden, con las demás etiquetas de uso (espejo de understood_by_label en
// DictionaryHelper). Con región, la IA lo mide entre los nativos de esa región: "en México, no todos
// lo entienden". "Casi todos", con o sin región, solo si no es común (una rara que todos entienden),
// y sin la definición (la cabeza) no se sabe: espera.
function understoodChip(response, region) {
  const value = response.understood_by;
  if (!UNDERSTOOD_KEY[value]) return '';
  const meaning = response.meaning || {};
  const commonality = (meaning.target_language_version || {}).commonality || (meaning.native_language_version || {}).commonality;
  if (value === 'almost_all' && (!commonality || ['muy común', 'común'].includes(commonality))) return '';
  const label = region ? t(`${UNDERSTOOD_KEY[value]}InRegion`, region) : t(UNDERSTOOD_KEY[value]);
  return `<span class="coco-chip coco-chip--understood-${value}">${escapeHtml(label)}</span>`;
}

// Otras oraciones reales donde se buscó esta misma acepción (las tuyas y las de páginas públicas).
function renderExamples(examples) {
  if (!examples.length) return '';
  // solo http(s): un javascript: en un href es XSS (el servidor ya solo guarda orígenes http(s))
  const host = (url) => {
    try {
      const parsed = new URL(url);
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.hostname.replace(/^www\./, '') : '';
    } catch (_) { return ''; }
  };
  return `
    <div class="coco-label">${t('otherExamples')}</div>
    <ul class="coco-sense-examples">
      ${examples.map((e) => `<li>“${escapeHtml(e.sentence)}”${speakButton(e.sentence)}${e.context_url && host(e.context_url)
        ? ` <a class="coco-sense-source" href="${escapeHtml(e.context_url)}" target="_blank" rel="noreferrer">${escapeHtml(host(e.context_url))}</a>` : ''}</li>`).join('')}
    </ul>`;
}

// 🔊 Escuchar la palabra o la oración con la voz del navegador (Web Speech API): gratis, sin servidor.
// Sin botón si el navegador no habla o lista voces y ninguna es del idioma meta. Una oración suena
// mejor que una palabra sola: con contexto la voz acierta los homógrafos ("I read it yesterday").
// Espejo de speak_controller.js y dictionary/_speak en Coco-Languages/coco.
// TODO (Michael, 2026-12-16: se lanza así en todos los idiomas, sabiendo que a veces falla): esta voz
// pronuncia MAL algunas palabras, sobre todo los homógrafos del inglés ("read", "lead", "tear" salieron
// mal el 13/11 aun dentro de una oración), y su acento es el del aparato, no el de la región de la
// acepción. Reemplazarla por Gemini TTS desde el servidor con cada audio guardado (coco-hq BACKLOG ›
// "Pronunciación exacta"): solo cambia el clic de wireSpeak, con esta voz como respaldo.
let speakLang = '';

function speakVoice(lang) {
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return null; // no las lista (todavía): que elija el navegador por `lang`
  const base = (v) => v.lang.toLowerCase().replace('_', '-');
  const mine = voices.filter((v) => base(v).split('-')[0] === lang.toLowerCase());
  if (!mine.length) return undefined;
  const preferred = (navigator.languages || []).map((l) => l.toLowerCase());
  return mine.find((v) => preferred.includes(base(v))) || mine.find((v) => v.default) || mine[0];
}

function speakButton(text) {
  if (!text || !speakLang || !('speechSynthesis' in window) || speakVoice(speakLang) === undefined) return '';
  return ` <button type="button" class="coco-speak" data-speak="${escapeHtml(text)}" data-speak-lang="${escapeHtml(speakLang)}"
    title="${escapeHtml(t('listen'))}" aria-label="${escapeHtml(t('listen'))}">🔊</button>`;
}

// una vez por contenedor (se vuelve a pintar con cada cambio); en captura, para que el clic no abra
// la opción ni nada de lo que haya debajo
function wireSpeak(body) {
  if (body.dataset.speakWired) return;
  body.dataset.speakWired = '1';
  body.addEventListener('click', (event) => {
    const button = event.target.closest('.coco-speak');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(button.dataset.speak);
    utterance.lang = button.dataset.speakLang;
    const voice = speakVoice(utterance.lang);
    if (voice) utterance.voice = voice;
    utterance.rate = 0.9;
    speechSynthesis.speak(utterance);
  }, true);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// Las letras del sistema de diseño (EB Garamond y Figtree, OFL, en fonts/, solo latín). En el popup van
// con la ruta relativa; en el popover, como el Shadow DOM no registra @font-face, content.js las pone en
// el documento con chrome.runtime.getURL (web_accessible_resources en manifest.json). Se registran como
// "Coco EB Garamond" y "Coco Figtree": con el nombre de siempre, una página que ya usa esas letras
// tomaría las nuestras, o nosotros las suyas (Michael, revisión de extensión#50).
const FONT_FILES = [
  ['Coco EB Garamond', 400, 'normal', 'eb-garamond-latin-400-normal'], ['Coco EB Garamond', 500, 'normal', 'eb-garamond-latin-500-normal'],
  ['Coco EB Garamond', 400, 'italic', 'eb-garamond-latin-400-italic'], ['Coco EB Garamond', 500, 'italic', 'eb-garamond-latin-500-italic'],
  ['Coco Figtree', 400, 'normal', 'figtree-latin-400-normal'], ['Coco Figtree', 500, 'normal', 'figtree-latin-500-normal'],
  ['Coco Figtree', 600, 'normal', 'figtree-latin-600-normal'],
];
function fontFaceCss(urlFor) {
  return FONT_FILES.map(([family, weight, style, file]) =>
    `@font-face { font-family: "${family}"; font-style: ${style}; font-weight: ${weight}; font-display: swap; src: url("${urlFor(`fonts/${file}.woff2`)}") format("woff2"); }`
  ).join('\n');
}

const CSS = `
/* El sistema de diseño de Paco (coco-hq/design/system/tokens.css, 19/12/2026): los tokens que usa el
   popover, en :host (Shadow DOM) y :root (popup). Igual que la app (coco#88); un cambio se hace allá. */
:host, :root {
  --bg: #1b1d1d; --surface-1: #232626; --surface-2: #2b2f2e; --surface-3: #353938;
  --line: rgba(244, 241, 230, 0.10); --line-strong: rgba(244, 241, 230, 0.40);
  --ink: #f4f1e6; --ink-muted: #bab7af; --ink-subtle: #a19f97; --ink-disabled: #65635c; --ink-inverse: #1b1d1d;
  --green: #8ff394; --green-pressed: #7bd77f; --on-green: #102414; --green-soft: #2b3b2e;
  --orange: #fd9d5d; --orange-soft: #3b2f26; --sky: #cbf4ff; --sky-soft: #303738;
  --coral: #ff5562; --coral-text: #ff7a84; --coral-soft: #3f2628; --butter: #f2d06b; --butter-soft: #373427;
  --shadow-float: 0 8px 24px rgba(0, 0, 0, 0.35);
  --radius-sm: 10px; --radius-md: 14px; --radius-lg: 20px; --radius-full: 999px;
  --font-serif: "Coco EB Garamond", "Iowan Old Style", Georgia, serif;
  --font-sans: "Coco Figtree", -apple-system, "SF Pro Text", system-ui, sans-serif;
}
:host { all: initial; }
.coco-bubble, .coco-popover {
  position: absolute;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  box-shadow: 0 8px 24px rgba(0,0,0,.28);
  border-radius: 10px;
}
.coco-bubble {
  background: var(--green); color: var(--on-green); border: 0; cursor: pointer;
  font-size: 13px; font-weight: 600; padding: 7px 12px;
}
.coco-popover {
  background: var(--bg); color: var(--ink); width: 300px; padding: 12px 14px;
  font-size: 14px; line-height: 1.45;
}
.coco-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.coco-term { font-weight: 700; font-size: 15px; }
.coco-headword { font-weight: 700; font-size: 18px; margin-bottom: 4px; }
.coco-your-sentence { color: var(--ink-muted); font-style: italic; margin: 0 0 8px; }
.coco-your-sentence-label { font-style: normal; font-weight: 600; color: var(--ink-muted); }
.coco-headword-form { font-weight: 400; color: var(--ink-muted); }
.coco-speak { background: none; border: 0; padding: 0 4px; margin: 0; font: inherit; font-size: 0.85em; line-height: 1;
  cursor: pointer; opacity: 0.7; vertical-align: middle; }
.coco-speak:hover, .coco-speak:focus-visible { opacity: 1; }
.coco-close { background: none; border: 0; color: var(--ink-muted); font-size: 18px; cursor: pointer; line-height: 1; }
.coco-lang {
  margin-left: auto; background: var(--surface-2); color: var(--ink-muted); border: 0; border-radius: 999px;
  padding: 3px 6px; font-size: 12px; max-width: 110px; cursor: pointer;
}
.coco-body { margin-top: 8px; }
.coco-loading, .coco-error { color: var(--ink-muted); font-size: 13px; }
/* "Buscando…" y "Llega el matiz…" laten igual (como el botón de buscar en la app) */
.coco-loading { animation: coco-pulse 1.2s ease-in-out infinite; }
.coco-nuance { margin-top: 8px; }
/* la frase tal como está en la oración, con su traducción (.aidict-here en la app) */
.coco-here { margin: 8px 0 10px; padding-left: 10px; border-left: 2px solid var(--line); }
.coco-here .coco-label { margin: 0 0 2px; }
.coco-here-text { color: var(--ink-muted); }
.coco-here-translation { font-weight: 600; font-size: 16px; line-height: 1.3; }
@keyframes coco-pulse { 50% { opacity: 0.4; } }
.coco-error { color: var(--coral-text); }
.coco-notice { font-size: 12px; color: var(--ink-muted); margin-bottom: 6px; }
/* arriba tu idioma, grande (se entiende de un vistazo); abajo la seña en el idioma meta, más
   chica y atenuada (Michael, 2026-11-08). Igual que _gloss en la app. */
.coco-translation { font-weight: 600; font-size: 15px; line-height: 1.3; }
.coco-disambiguator { color: var(--ink); font-size: 15px; font-weight: 600; line-height: 1.3; }
.coco-translation:empty { display: none; }
.coco-translation + .coco-disambiguator { margin-top: 3px; color: var(--ink-muted); font-size: 14px; font-weight: 400; }
.coco-actions { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.coco-btn {
  background: var(--surface-2); color: var(--ink); border: 0; border-radius: 8px;
  padding: 7px 11px; font-size: 13px; font-weight: 600; cursor: pointer;
}
.coco-btn--primary { background: var(--green); color: var(--on-green); }
.coco-btn:disabled { opacity: .6; cursor: default; }
.coco-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.coco-chip { background: var(--surface-3); color: var(--ink-muted); border-radius: 999px; padding: 3px 9px; font-size: 12px; font-weight: 600; }
.coco-chip--level { position: relative; cursor: help; outline: none; }
.coco-tip-icon { margin-left: 5px; opacity: .7; font-weight: 400; }
.coco-chip--verdict { position: relative; cursor: help; outline: none; }
/* pointer-events: none: el tooltip tapaba "Añadir al mazo / A mi lista" y el clic caía en el chip
   (Michael, 12/11: "the buttons don't work, overlapping"). :focus-visible y no :focus: con el ratón
   un clic en el chip lo dejaba abierto encima de los botones; con el teclado sigue saliendo. */
.coco-chip--level:hover::after, .coco-chip--level:focus-visible::after,
.coco-chip--verdict[data-tip]:hover::after, .coco-chip--verdict[data-tip]:focus-visible::after {
  content: attr(data-tip); position: absolute; pointer-events: none; top: calc(100% + 6px); left: 0; z-index: 5; width: 240px;
  padding: 8px 10px; border-radius: 8px; background: var(--surface-1); border: 1px solid var(--line);
  box-shadow: 0 6px 18px rgba(0,0,0,.4); color: var(--ink); font-size: 12px; font-weight: 400;
  line-height: 1.4; white-space: pre-line;
}
.coco-chip--band-top1000, .coco-chip--deck_now { background: var(--surface-3); color: var(--sky); }
.coco-chip--band-top2000 { background: var(--surface-3); color: var(--ink-muted); }
.coco-chip--band-top5000, .coco-chip--later { background: var(--butter-soft); color: var(--butter); }
.coco-chip--band-rare { background: var(--orange-soft); color: var(--orange); }
.coco-usage { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.coco-chip--warning { background: var(--coral-soft); color: var(--coral-text); }
/* región: resalta como advertencia (fuera de ahí puede no usarse); 📍 y no bandera, como la app */
.coco-chip--region { background: var(--surface-3); color: var(--ink-muted); }
.coco-chip--understood-almost_all { background: var(--surface-3); color: var(--sky); }
.coco-chip--understood-many { background: var(--butter-soft); color: var(--butter); }
.coco-chip--understood-few { background: var(--coral-soft); color: var(--coral-text); }
.coco-reason { color: var(--ink-muted); font-size: 12px; margin-top: 4px; }
.coco-saved { color: var(--green); font-size: 13px; font-weight: 600; }
.coco-cardpick { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.coco-cardpick .coco-label { margin: 0; }
.coco-cardopt { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; }
.coco-cardopt:focus-within { border-color: var(--green); }
.coco-cardopt .coco-card-input { margin-top: 0; }
.coco-cardopt-back { color: var(--ink-muted); }
.coco-cardopt-add { align-self: flex-start; }
.coco-cardopt--saving { opacity: .6; }
.coco-pick-back { all: unset; cursor: pointer; color: var(--green); font-size: 13px; font-weight: 600; }
.coco-saved-term { font-weight: 700; margin-bottom: 4px; }
.coco-toast { position: sticky; top: 0; z-index: 2; margin-bottom: 8px; padding: 8px 12px; border-radius: 8px; background: var(--green); color: var(--on-green); font-size: 13px; font-weight: 700; box-shadow: 0 4px 12px rgba(0,0,0,.3); animation: coco-toast-in .25s ease-out; transition: opacity .4s, transform .4s; }
.coco-toast--out { opacity: 0; transform: translateY(-6px); }
@keyframes coco-toast-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
.coco-card-preview--new { animation: coco-card-pop .45s ease-out; border-color: var(--green); }
@keyframes coco-card-pop { 0% { transform: scale(.94); opacity: 0; } 60% { transform: scale(1.03); opacity: 1; } 100% { transform: scale(1); } }
.coco-card-preview { margin-top: 6px; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; font-size: 13px; }
.coco-card-side { padding: 6px 10px; color: var(--ink); }
.coco-card-text { white-space: pre-line; } /* el frente/dorso editado puede tener varias líneas */
.coco-card-side + .coco-card-side { border-top: 1px dashed var(--line); }
.coco-card-tools { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 4px 10px 8px; }
.coco-card-edit, .coco-card-cancel, .coco-card-delete { all: unset; cursor: pointer; color: var(--green); font-size: 12px; font-weight: 600; }
.coco-card-delete { color: var(--coral-text); margin-left: auto; }
.coco-card-delete--armed { font-weight: 700; }
.coco-card-input { box-sizing: border-box; width: 100%; margin-top: 2px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface-1); color: var(--ink); font: inherit; resize: vertical; }
.coco-card-error { padding: 0 10px 8px; }
.coco-card-label { display: block; color: var(--ink-muted); font-size: 10px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
.coco-foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 6px 12px; }
.coco-foot-off { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
.coco-link { display: inline-block; margin-top: 10px; color: var(--ink-muted); font-size: 12px; }
.coco-report-open { background: none; border: 0; padding: 0; color: var(--ink-subtle); font-size: 12px; cursor: pointer; }
.coco-report { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 8px; }
.coco-report[hidden] { display: none; }
.coco-report-note { box-sizing: border-box; width: 100%; background: var(--surface-1); border: 1px solid var(--line); border-radius: 8px; color: var(--ink); font: inherit; font-size: 13px; padding: 6px 8px; resize: vertical; }
.coco-report-thanks { margin-top: 8px; color: var(--ink-muted); font-size: 12px; }
.coco-other-sense { background: none; border: 0; padding: 0; color: var(--ink-subtle); font-size: 12px; cursor: pointer; }
.coco-sense-examples { margin: 4px 0 0; padding-left: 18px; }
.coco-sense-examples li { margin-bottom: 4px; font-style: italic; }
.coco-sense-source { margin-left: 4px; color: var(--ink-muted); font-size: 11px; font-style: normal; }
.coco-details { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 8px; font-size: 13px; }
.coco-details p { margin: 0 0 8px; }
.coco-langs { display: inline-flex; gap: 2px; background: var(--surface-1); border-radius: 999px; padding: 2px; margin-bottom: 8px; }
.coco-lang-btn { background: none; border: 0; color: var(--ink-muted); border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
.coco-lang-btn--active { background: var(--surface-2); color: var(--ink); }
.coco-meaning { color: var(--ink); }
.coco-label { color: var(--orange); font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; margin: 10px 0 4px; }
.coco-muted { color: var(--ink-muted); }
.coco-examples, .coco-options { margin: 0; padding-left: 18px; }
.coco-examples li, .coco-options li { margin-bottom: 6px; }
.coco-option-phrase { font-weight: 700; }
.coco-option-head { display: flex; align-items: center; gap: 8px; }
.coco-option-card { all: unset; cursor: pointer; margin-left: auto; padding: 3px 10px; border-radius: 999px; background: var(--green); color: var(--on-green); font-size: 12px; font-weight: 700; white-space: nowrap; }
.coco-option-card--done { cursor: default; background: var(--green-soft); color: var(--green); }
.coco-option-open { all: unset; cursor: pointer; display: inline-block; margin-top: 4px; color: var(--green); font-size: 12px; }
.coco-option-chips { margin-top: 4px; }
.coco-pending { visibility: hidden; }
.coco-option-sentence { font-style: italic; color: var(--ink-muted); margin-top: 4px; }
.coco-note { color: var(--ink-muted); font-size: 12px; margin-top: 2px; }
.coco-mynote-box { margin-top: 10px; }
.coco-mynote { display: flex; align-items: baseline; gap: 8px; width: 100%; background: none; border: 0; padding: 0; text-align: left; cursor: pointer; font: inherit; }
.coco-mynote-text { flex: 1; color: var(--ink); font-size: 13px; border-left: 3px solid var(--butter); padding-left: 8px; white-space: pre-line; }
.coco-mynote-action { color: var(--ink-muted); font-size: 12px; }
.coco-mynote-input { width: 100%; box-sizing: border-box; background: var(--surface-1); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; font: inherit; font-size: 13px; resize: vertical; margin-bottom: 6px; }

/* ---- Sistema de diseño de Paco: letras y formas (como aidict.css en la app, coco#88) ---- */
.coco-bubble, .coco-popover { font-family: var(--font-sans); border-radius: var(--radius-md); box-shadow: var(--shadow-float), inset 0 0 0 1px var(--line); }
.coco-popover { width: 320px; padding: 14px 16px; }
.coco-headword, .coco-term, .coco-saved-term, .coco-option-phrase { font-family: var(--font-serif); font-style: italic; font-weight: 500; }
.coco-headword { font-size: 26px; line-height: 30px; }
.coco-headword-form { font-style: normal; font-size: 17px; }
.coco-disambiguator, .coco-meaning, .coco-details p, .coco-examples li, .coco-options li, .coco-sense-examples li,
.coco-your-sentence, .coco-option-sentence, .coco-mynote-text, .coco-card-side { font-family: var(--font-serif); }
.coco-translation + .coco-disambiguator { font-size: 16px; }
.coco-details { font-size: 15px; line-height: 1.45; }
.coco-label { font-family: var(--font-sans); font-size: 12px; font-weight: 600; letter-spacing: .08em; color: var(--orange); }
.coco-card-label { letter-spacing: .08em; color: var(--ink-subtle); }
.coco-btn { border-radius: var(--radius-sm); font-family: var(--font-sans); padding: 8px 12px; font-size: 14px; }
.coco-btn--primary:hover { background: var(--green-pressed); }
.coco-option-card { border-radius: var(--radius-sm); }
.coco-chip { font-family: var(--font-sans); font-weight: 500; }
/* el selector de idioma: control segmentado, lo elegido en crema (el verde es para actuar) */
.coco-langs { background: var(--surface-2); padding: 3px; }
.coco-lang-btn--active { background: var(--ink); color: var(--ink-inverse); }
.coco-card-preview, .coco-cardopt { border-radius: var(--radius-sm); }
.coco-mynote-text { border-left-color: var(--orange); }
.coco-popover :is(button, a, input, textarea, select):focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
`;
