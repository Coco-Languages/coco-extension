// Pantalla única: login y a qué servidores apuntar. Se abre desde el icono de la extensión.

const $ = (id) => document.getElementById(id);

function send(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({type, payload}, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error((res && res.error) || 'Algo falló.'));
      resolve(res.data);
    });
  });
}

function status(message, kind) {
  $('status').textContent = message;
  $('status').className = `status ${kind || ''}`;
}

send('config').then(({apiBase, webBase, token}) => {
  $('apiBase').value = apiBase;
  $('webBase').value = webBase;
  if (token) status('Sesión activa.', 'ok');
});

$('login').addEventListener('click', () => {
  status('Entrando…');
  send('login', {email: $('email').value.trim(), password: $('password').value})
    .then(() => status('Listo. Ya puedes capturar.', 'ok'))
    .catch((error) => status(error.message, 'error'));
});

$('save').addEventListener('click', () => {
  chrome.storage.local
    .set({apiBase: $('apiBase').value.trim(), webBase: $('webBase').value.trim()})
    .then(() => status('Servidores guardados.', 'ok'));
});
