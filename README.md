# Coco Capture

Extensión de Chrome (Manifest V3) para capturar vocabulario mientras lees en internet.

Selecciona una palabra o frase en cualquier página → sale una burbuja "Pregunta a Coco" → el popover
muestra el gloss del AI Dictionary y te deja **agregarla a tu lista**, **sacar una carta para el mazo**
o ignorarla cerrando.

No reemplaza al buscador de la app web (`coco`): la extensión es el atajo para capturar sin
salir de lo que estás leyendo, y "Ver completo" te lleva a la webapp cuando quieres el detalle.

## Instalar (unpacked)

1. Chrome → `chrome://extensions` → activa **Developer mode**.
2. **Load unpacked** → elige esta carpeta (`coco-extension/`).
3. Clic en el icono de la extensión → entra con tu correo y contraseña de Coco.
4. Para trabajar contra el backend local, abre "Servidores" y pon:
   - API y Webapp: `http://localhost:3000` (la app `coco` sirve las dos desde el mismo puerto)

Tras editar cualquier archivo, pulsa el botón de recargar de la extensión en `chrome://extensions`
y recarga la pestaña donde estés probando.

## Cómo funciona

- `content.js` — detecta la selección (con el ratón o con Shift + flechas, también dentro de
  campos de texto), extrae la oración de contexto (del párrafo entero, aunque la palabra sea un enlace o esté en negrita; nada de los párrafos vecinos, ni lo oculto, ni campos o editores: `bin/test`) y pinta la UI dentro de un Shadow DOM (el CSS de
  la página no la toca). No corre en `chrome://`, la Chrome Web Store, el visor de PDF, dentro de
  iframes, ni en páginas que pintan el texto en canvas (Google Docs); tampoco en pestañas abiertas
  antes de instalar o actualizar la extensión (hay que recargarlas). Más de 120 caracteres es un
  párrafo, no un término: no sale la burbuja.
- `_locales/{en,es,fr}/messages.json` — todos los textos (`chrome.i18n`, vía `t()` en `render.js`).
  Salen en el idioma de Chrome; si no es inglés, español ni francés, en inglés. El API recibe ese idioma en
  `Accept-Language`, así que el porqué del veredicto llega en el mismo idioma (en la app nueva).
- `background.js` — todas las llamadas al API. Vive en el origen de la extensión, así que el CSP
  de la página no puede bloquearlas. Guarda el JWT en `chrome.storage.local`.
- `render.js` — el resultado del AI Dictionary (gloss, chips, veredicto, definición desplegable,
  botones) y su CSS. Compartido entre el popover de la página y el popup del ícono.
- `popup.html` / `popup.js` — el ícono de la extensión: login si no hay sesión; si la hay, un
  buscador (palabra + contexto, pestañas "¿Qué significa?" / "¿Cómo se dice?") para lo que no se
  puede seleccionar en una página. La última búsqueda sigue ahí al cerrar y abrir el popup, hasta
  que haces otra, también si buscaste con la burbuja (`chrome.storage.session`: se borra al cerrar Chrome o la sesión). También
  configuración de servidores y cerrar sesión. Con una respuesta en pantalla, el formulario se
  pliega en una lupa en la cabecera (en `coco` es una barra; en el popup pesaba demasiado).

## Endpoints que usa

| Acción | Endpoint |
|---|---|
| Buscar | `POST /api/v1/ai_dictionary/search_stream` (NDJSON: primero la cabeza con el gloss y la banda, en «¿cómo digo?» con cada opción exact en cuanto se escribe, luego la respuesta completa; manda `context_url`: solo el dominio de la página, nada si es un sitio privado o si lo escribiste tú en un campo, `publicOrigin` en `content.js`). Si el servidor no la tiene (404), `POST /api/v1/ai_dictionary/search` |
| A mi lista | `PUT /api/v1/captured_terms/:id/add_to_list` |
| Tu nota (sale en el dorso de sus cartas) | `PUT /api/v1/captured_terms/:id/note` con `note_was` (la nota que se veía: si cambió por otro lado, Coco conserva las dos) (solo la app nueva) |
| Cuánto tardó en verse la respuesta | `POST /api/v1/ai_dictionary/timing` (`response_id`, `first_useful` y `complete` en segundos, `surface` popover/popup; queda en `ai_responses.meta`). Lo mide `searchStreaming` (`render.js`). Un servidor viejo contesta 404 y no pasa nada |
| ¿No es este sentido? | `POST /api/v1/captured_terms/:id/other_sense?response_id=` (la respuesta que se ve; solo la app nueva, `Coco-Languages/coco`) |
| Al mazo | `GET /api/v1/captured_terms/:id/flashcard_candidates?response_id=` (la respuesta que se ve) + `POST /api/v1/flashcards` (con el `response_id` de la candidata: la carta guarda la oración de esa búsqueda) |
| Editar / borrar la carta recién creada | `PUT /api/v1/flashcards/:id` (front, back) · `DELETE /api/v1/flashcards/:id` |
| Carta propia (el "+" del popup) | `POST /api/v1/flashcards/review` (revisión opcional de Coco) + `POST /api/v1/flashcards` con `card_type: custom` y `extra` {hint, note, review}. Los dos con el idioma que se veía al enviarla. El borrador vive en `storage.session` (`cardDraft`) hasta guardar, cancelar o cerrar sesión |
| ¿Algo raro? | `POST /api/v1/reports` (`captured_term_id`, `response_id` de la respuesta que se ve, `note`; guarda un `Report`, se revisa en `/admin/busquedas` de `coco`) |
| Login | `POST /login` (el JWT vuelve en el header `authorization`) |
| Idiomas | `GET /api/v1/my_languages` |
| Errores de la extensión (bugs de JS) | `POST /api/v1/client_errors` (`message`, `stack`, `context` popover/popup/background, `version`; el servidor los reenvía a Sentry con `source: extension`). Lo manda `background.js`; `render.js` atrapa los del popover y el popup. Solo app nueva; un servidor viejo contesta 404 y no pasa nada |

`captured_terms.context_url` guarda solo el dominio (desde la 0.6.5 la extensión ya no manda la dirección completa).

El selector de idioma sí pidió backend: los endpoints V1 aceptan ahora `language_role_id`
(concern `V1Role`), y hay un `GET /api/v1/my_languages`. Se hizo así para NO reusar
`change_active_domain`, que cambia el rol activo de toda la cuenta y le movería el piso a la
webapp abierta en otra pestaña. El selector solo aparece si estudias más de un idioma, y cambiarlo
repite la búsqueda porque la respuesta depende del idioma meta.

"Al mazo" (y el "+ Carta" de cada opción de "¿cómo digo?") abre una vista con las cartas posibles, con su tipo,
frente y reverso, y eliges una antes de crearla, como en la webapp (Michael, 12/11: ver y pensar la
carta también enseña). En "¿cómo digo?" con oración son dos por opción: con tu oración o solo la
frase. Crear la carta marca la entrada como `learned`. Después se ve la carta creada y el popup
vuelve a vacío.

## Pendientes conocidos

- El idioma elegido se recuerda en `chrome.storage.local` y es independiente del rol activo de la
  webapp. Si te confunde tener dos "idiomas actuales", hay que unificarlo.
- Sin deduplicación: capturar dos veces el mismo término crea dos entradas (ya pasa en la webapp).
- Sin iconos propios todavía.
