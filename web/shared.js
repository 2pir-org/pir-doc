// Общие для страниц: запросы к API, названия ролей, мелкое форматирование.

// Базовый путь программы: страница живёт под ним (портал), запросы идут туда же.
// Путь берётся из адреса страницы — поэтому программа работает и под префиксом, и без него.
export const BASE = (() => {
  const base = new URL('.', location.href).pathname;
  return base.endsWith('/') ? base : base + '/';
})();

// Только известные цвета, без чтения DOM, cookies и стилей родительской страницы.
if (window.parent !== window) {
  const root = document.documentElement;
  root.dataset.framed = '';
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'pir-doc:theme') return;
    for (const name of ['bg', 'card', 'line', 'text', 'muted', 'accent', 'accent-soft', 'hover', 'danger', 'focus']) {
      const color = event.data.colors?.[name];
      const key = '--pir-doc-' + name;
      if (typeof color === 'string' && CSS.supports('color', color)) root.style.setProperty(key, color);
      else root.style.removeProperty(key);
    }
    const {font, scheme} = event.data;
    if (typeof font === 'string' && CSS.supports('font-family', font)) root.style.setProperty('--host-font', font);
    root.style.colorScheme = ['light','dark'].includes(scheme) ? scheme : 'light dark';
  });
}

/**
 * Адрес внутри программы: путь от корня программы.
 * @param {string} path - путь от корня программы.
 * @returns {string} адрес с учётом базового пути.
 */
export const apiUrl = (path) => BASE + String(path ?? '').replace(/^\/+/, '');

export async function api(path, { method = 'GET', body, signal } = {}) {
  const init = { method, headers: {}, signal };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(apiUrl(path), init);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(data?.error ?? `HTTP ${res.status}`);
    error.status = res.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

export function accessNotice(reason) {
  const text = reason === 'ended' ? 'Доступ к документу отозван или документ удалён.' :
    'Пользователь или права изменились. Откройте документ заново.';
  return element('section', {class:'card'}, element('p', {role:'alert', text}),
    element('a', {href:'./'}, 'К списку документов'));
}

export const ROLE_NAMES = { owner: 'владелец', editor: 'редактор', suggester: 'предложения', viewer: 'наблюдатель' };

export const initials = (name) => String(name ?? '')
  .split(/\s+/)
  .filter(Boolean)
  .slice(0, 2)
  .map((word) => word[0])
  .join('')
  .toUpperCase();

export const formatDate = (iso) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function avatar(person) {
  const tone = [...String(person.id ?? person.name)].reduce((sum, char) => sum + char.codePointAt(0), 0) % 4;
  return element('span', {class: 'person-avatar', 'data-tone': String(tone), 'aria-hidden': 'true',
    text: person.agent ? 'ИИ' : initials(person.name) || '•'});
}

export async function confirmAction({title, message, action}) {
  const dialog = element('dialog', {class: 'confirmation', 'aria-label': title});
  dialog.append(element('form', {class: 'inner', method: 'dialog'},
    element('h2', {text: title}),
    element('p', {class: 'note', text: message}),
    element('div', {class: 'dialog-actions'},
      element('button', {value: 'cancel', autofocus: ''}, 'Отмена'),
      element('button', {value: 'confirm', class: 'danger'}, action))));
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, {once: true}));
  document.body.append(dialog);
  dialog.showModal();
  await closed;
  dialog.remove();
  return dialog.returnValue === 'confirm';
}

export function element(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}
