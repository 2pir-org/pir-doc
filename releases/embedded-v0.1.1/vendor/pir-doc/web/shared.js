// Общие для страниц: запросы к API, названия ролей, мелкое форматирование.

// Базовый путь программы: страница живёт под ним (портал DSH), запросы идут туда же.
// Путь берётся из адреса страницы — поэтому программа работает и под префиксом, и без него.
export const BASE = (() => {
  const base = new URL('.', location.href).pathname;
  return base.endsWith('/') ? base : base + '/';
})();

// Рамка портала и сама программа на одном origin. Для самостоятельного
// запуска остаются локальные токены из style.css.
function inheritDshTheme() {
  let frame;
  try { frame = window.frameElement; } catch { return; }
  if (!frame) return;
  const host = frame.ownerDocument;
  const hostWindow = host.defaultView;
  const systemTheme = hostWindow.matchMedia('(prefers-color-scheme: dark)');
  const tokens = [
    '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-border-l3',
    '--dsw-alias-interactive-bg-hover', '--dsw-alias-state-business-tertiary',
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-primary-bluish',
    '--dsw-alias-button-primary-fill', '--dsw-alias-label-primary-foreground',
    '--dsw-focus-ring-color', '--dsw-static-red-500',
  ];
  const root = document.documentElement;
  const update = () => {
    const theme = hostWindow.getComputedStyle(frame);
    if (!theme.getPropertyValue(tokens[0]).trim()) return;
    root.dataset.embedded = '';
    for (const token of tokens) root.style.setProperty(token, theme.getPropertyValue(token).trim());
    root.style.setProperty('--host-font', theme.fontFamily);
    root.style.colorScheme = theme.colorScheme === 'normal' ? 'light dark' : theme.colorScheme;
  };
  const observer = new MutationObserver(update);
  for (const node of [host.documentElement, host.body]) {
    observer.observe(node, {attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style']});
  }
  systemTheme.addEventListener('change', update);
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    observer.disconnect();
    systemTheme.removeEventListener('change', update);
  });
  update();
}

inheritDshTheme();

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
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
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
