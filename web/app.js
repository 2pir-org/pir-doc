// Страница «Документы»: вход, список документов, участники и приглашения.
import { accessNotice, api, avatar, confirmAction, element, formatDate, ROLE_NAMES } from './shared.js';
import { mountInvitations } from './invitations.js';

const $ = (id) => document.getElementById(id);
const invite = new URLSearchParams(location.search).get('invite');
let current = null;
let documents = [];
let membersRequest = null;
const plurals = new Intl.PluralRules('ru-RU');
const collator = new Intl.Collator('ru-RU', {sensitivity: 'base', numeric: true});
const scopeButtons = [...document.querySelectorAll('[data-scope]')];
const sortField = $('document-sort');
const librarySettings = 'pir-doc-library-view';
let scope = 'all';
try {
  const saved = JSON.parse(sessionStorage.getItem(librarySettings) ?? sessionStorage.getItem('svod-library-view'));
  if (scopeButtons.some(button => button.dataset.scope === saved?.scope)) scope = saved.scope;
  if ([...sortField.options].some(option => option.value === saved?.sort)) sortField.value = saved.sort;
} catch {}
const invitations = mountInvitations($('invite-box'));

async function boot() {
  const reason = new URLSearchParams(location.search).get('access');
  if (reason === 'ended' || reason === 'changed') {
    document.querySelector('main').replaceChildren(accessNotice(reason));
    return;
  }
  current = await api('/api/users/me').catch(() => null);
  if (current?.id) {
    if (invite) {
      const doc = await api('/api/invites/accept', { method: 'POST', body: { token: invite } }).catch((error) => { $('list-error').textContent = error.message; return null; });
      if (doc) return location.replace(`doc.html?id=${doc.id}`);
    }
    return showList();
  }
  const health = await api('/api/health');
  showAuth(health.bootstrap ? 'first' : invite ? 'redeem' : 'login');
}

function showAuth(mode) {
  $('auth').hidden = false;
  if (mode === 'first') {
    $('auth-title').textContent = 'Первый запуск';
    $('auth-note').textContent = 'Пользователей ещё нет — создайте первого, он станет владельцем загружаемых документов.';
    $('first').hidden = false;
  } else if (mode === 'redeem') {
    $('auth-title').textContent = 'Вас пригласили к документу';
    $('auth-note').textContent = 'Укажите имя — оно будет подписывать ваши правки и комментарии.';
    $('redeem').hidden = false;
  } else {
    $('login').hidden = false;
  }
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  await run(() => api('/api/session', { method: 'POST', body: { token: $('key').value.trim() } }), () => location.reload());
});
function showNewLogin(result) {
  const target = result.document ? 'doc.html?id=' + encodeURIComponent(result.document.id) : './';
  if (!result.loginKey) return location.replace(target);
  $('first').hidden = $('redeem').hidden = true;
  $('auth-title').textContent = 'Сохраните ключ входа';
  $('auth-note').textContent = 'Скопируйте ключ в менеджер паролей. Он понадобится для повторного входа. После продолжения увидеть его снова нельзя.';
  $('new-login').hidden = false;
  const field = $('new-key');
  field.value = result.loginKey;
  field.onfocus = () => field.select();
  $('show-key').onclick = () => {
    const visible = field.type === 'password';
    field.type = visible ? 'text' : 'password';
    $('show-key').textContent = visible ? 'Скрыть ключ' : 'Показать ключ';
    $('show-key').setAttribute('aria-pressed', String(visible));
    field.focus();
  };
  function clearKey() { field.value = ''; }
  window.addEventListener('pagehide', clearKey, {once:true});
  $('key-saved').onclick = () => { clearKey(); location.replace(target); };
  field.focus();
}

$('first').addEventListener('submit', async (event) => {
  event.preventDefault();
  await run(() => api('/api/users', { method: 'POST', body: { name: $('first-name').value } }), showNewLogin);
});
$('redeem').addEventListener('submit', async (event) => {
  event.preventDefault();
  await run(() => api('/api/invites/redeem', { method: 'POST', body: { token: invite, name: $('redeem-name').value } }), showNewLogin);
});

async function run(action, done) {
  $('auth-error').textContent = '';
  try {
    await done(await action());
  } catch (error) {
    $('auth-error').textContent = error.message;
  }
}

async function showList() {
  $('auth').hidden = true;
  $('list').hidden = false;
  $('who').textContent = current.name;
  $('account-trigger').replaceChildren(avatar(current));
  $('logout').onclick = async () => { await api('/api/session', { method: 'DELETE' }); location.reload(); };
  await renderDocs();
}

const uploadFile = $('upload-file');
const uploadPicker = $('upload-picker');
const uploadSubmit = $('upload-submit');

function showSelectedFile() {
  const file = uploadFile.files[0];
  const name = $('upload-file-name');
  $('upload-details').hidden = !file;
  $('upload').classList.toggle('has-file', Boolean(file));
  $('upload-selection').hidden = !file;
  $('upload-picker-label').textContent = file ? 'Заменить файл' : 'Выбрать DOCX';
  name.textContent = file?.name ?? '';
  name.title = file?.name ?? '';
  $('upload-file-size').textContent = file
    ? new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(file.size / 1024) + ' КБ'
    : '';
  $('upload-status').textContent = file ? `Выбран файл ${file.name}` : 'Файл не выбран';
  uploadSubmit.disabled = !file;
}

uploadPicker.onclick = () => uploadFile.click();
uploadFile.onchange = () => {
  const file = uploadFile.files[0];
  $('list-error').textContent = '';
  if (file && !/\.docx$/i.test(file.name)) {
    uploadFile.value = '';
    $('list-error').textContent = 'Выберите документ в формате DOCX.';
  }
  showSelectedFile();
  if (uploadFile.files[0]) $('upload').elements.title.focus();
};
$('upload-remove').onclick = () => {
  uploadFile.value = '';
  $('list-error').textContent = '';
  showSelectedFile();
  uploadPicker.focus();
};

$('upload').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (uploadSubmit.disabled) return;
  $('list-error').textContent = '';
  const form = event.currentTarget;
  const body = new FormData(form);
  uploadSubmit.disabled = uploadPicker.disabled = $('upload-remove').disabled = true;
  uploadSubmit.textContent = 'Загрузка…';
  try {
    const doc = await api('/api/documents', { method: 'POST', body });
    form.reset();
    location.href = `doc.html?id=${doc.id}`;
  } catch (error) {
    $('list-error').textContent = error.message;
  } finally {
    uploadSubmit.textContent = 'Загрузить DOCX';
    uploadPicker.disabled = $('upload-remove').disabled = false;
    showSelectedFile();
  }
});

window.addEventListener('pageshow', (event) => {
  if (!event.persisted || !current?.id) return;
  renderDocs().catch((error) => { $('list-error').textContent = error.message; });
});

function documentCard(doc) {
  const count = Array.isArray(doc.versions) ? doc.versions.length : doc.versions ?? 0;
  const members = doc.members ?? [];
  const more = members.length - 3;
  const participants = element('button', {type: 'button', class: 'avatar-stack',
    'aria-label': `Участники документа «${doc.title}» · ${members.length}`,
    title: members.map(member => member.name).join(', '),
    onclick: () => openMembers(doc)});
  participants.append(...members.slice(0, 3).map(avatar));
  if (more > 0) participants.append(element('span', {class: 'person-avatar', 'aria-hidden': 'true', text: '+' + more}));
  const menu = doc.myRole === 'owner' ? element('details', {class: 'menu-disclosure'},
    element('summary', {class: 'icon-control', 'aria-label': 'Действия с документом «' + doc.title + '»', title: 'Действия'}, '⋯'),
    element('div', {class: 'floating-menu'},
      element('button', {class: 'link danger', onclick: async event => {
        const disclosure = event.target.closest('details');
        disclosure.open = false;
        disclosure.querySelector('summary').focus();
        await remove(doc);
      }}, 'Удалить документ'))) : null;
  return element('li', {class: 'document-card', 'data-document-id': doc.id},
    $('document-icon').content.cloneNode(true),
    element('div', {class: 'document-main'},
      element('a', {class: 'document-link', href: `doc.html?id=${encodeURIComponent(doc.id)}`, text: doc.title || 'Документ без названия'}),
      element('div', {class: 'document-meta'},
        element('span', {class: 'pill', 'data-role': doc.myRole, text: ROLE_NAMES[doc.myRole]}),
        count ? element('span', {class: 'version-label', text: count + ' ' + ({one: 'версия', few: 'версии', many: 'версий'})[plurals.select(count)]}) : null,
        element('time', {datetime: doc.updatedAt, title: 'Последнее изменение', text: formatDate(doc.updatedAt)}))),
    element('div', {class: 'document-actions'}, participants, menu));
}

function showDocuments() {
  const query = $('document-search').value.trim().toLocaleLowerCase('ru-RU');
  const oldest = sortField.value === 'oldest';
  const byName = sortField.value === 'name' || sortField.value === 'reverse-name';
  const direction = sortField.value === 'reverse-name' ? -1 : 1;
  const visible = documents.filter(doc => {
    const matchesScope = scope === 'all' || (scope === 'owned' ? doc.myRole === 'owner' : doc.myRole !== 'owner');
    return matchesScope && String(doc.title ?? '').toLocaleLowerCase('ru-RU').includes(query);
  }).sort((a, b) => {
    if (byName) return direction * collator.compare(a.title, b.title) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    return (oldest ? 1 : -1) * (Date.parse(a.updatedAt) - Date.parse(b.updatedAt)) || collator.compare(a.title, b.title);
  });
  $('docs').replaceChildren(...visible.map(documentCard));
  $('docs-empty').hidden = Boolean(visible.length);
  $('docs-empty').textContent = query ? 'По этому запросу ничего не найдено.'
    : scope === 'shared' ? 'Вам пока не открыли доступ к документам.'
      : 'Документов пока нет. Выберите DOCX, чтобы начать.';
  for (const button of scopeButtons) button.setAttribute('aria-pressed', String(scope === button.dataset.scope));
}

async function renderDocs() {
  documents = await api('/api/documents');
  showDocuments();
}

$('document-search').addEventListener('input', showDocuments);
$('document-search').addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
function applyLibraryView() {
  try { sessionStorage.setItem(librarySettings, JSON.stringify({scope, sort: sortField.value})); } catch {}
  showDocuments();
}
sortField.onchange = applyLibraryView;
for (const button of scopeButtons) button.onclick = () => {
  scope = button.dataset.scope;
  applyLibraryView();
};
document.addEventListener('click', event => {
  for (const details of document.querySelectorAll('.menu-disclosure[open]')) {
    if (!details.contains(event.target)) details.open = false;
  }
});
document.addEventListener('keydown', event => {
  const details = event.target.closest('.menu-disclosure[open]');
  if (event.key === 'Escape' && details) {
    details.open = false;
    details.querySelector('summary').focus();
  }
});

async function remove(doc) {
  if (!await confirmAction({title: 'Удалить документ?', action: 'Удалить',
    message: `«${doc.title}» и его версии будут удалены без возможности восстановления.`})) return;
  try {
    await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
    await renderDocs();
    $('document-search').focus();
  } catch (error) {
    $('list-error').textContent = error.message;
  }
}

const membersDialog = $('members');
const membersError = $('members-error');
const ownsMembersDialog = request => membersDialog.open && membersRequest === request;
membersDialog.addEventListener('close', () => {
  if (membersDialog.open || !membersRequest) return;
  const {id, controller} = membersRequest;
  controller.abort();
  membersRequest = null;
  invitations.close();
  $('docs').querySelector(`[data-document-id="${CSS.escape(id)}"] .avatar-stack`)?.focus();
});
$('members-close').onclick = () => membersDialog.close();

async function openMembers(doc) {
  const {id} = doc;
  if (membersDialog.open) return;
  membersRequest?.controller.abort();
  const request = {id, controller: new AbortController()};
  membersRequest = request;
  $('members-document').textContent = doc.title;
  $('member-list').replaceChildren(element('li', {class: 'note', role: 'status', text: 'Загружаем участников…'}));
  invitations.close();
  membersError.textContent = '';
  membersDialog.showModal();
  await renderMembers(request);
}

async function renderMembers(request) {
  const {id, controller} = request;
  const list = $('member-list');
  try {
    const doc = await api(`/api/documents/${id}`, {signal: controller.signal});
    if (!ownsMembersDialog(request)) return;
    const canManage = ['owner', 'editor'].includes(doc.myRole);
    if (canManage) invitations.open(id);
    else invitations.close();
    list.replaceChildren();
    for (const member of doc.members) {
      const removable = member.agent || (doc.myRole === 'owner' && member.id !== current.id);
      list.append(
        element(
          'li',
          {},
          avatar(member),
          element('span', { class: 'member-name', text: member.agent ? `${member.name} (ИИ)` : member.name }),
          element('span', { class: 'pill', text: ROLE_NAMES[member.role] }),
          canManage && removable ? element('button', { class: 'link danger', 'aria-label': `Убрать доступ: ${member.name}`, onclick: () => dropMember(request, member) }, 'Убрать') : null,
        ),
      );
    }
    const agentIn = doc.members.some((m) => m.agent);
    if (canManage && !agentIn) {
      list.append(element('li', {}, element('button', { class: 'link', onclick: async () => {
        try {
          await api(`/api/documents/${id}/agent`, { method: 'POST', body: {} });
          if (ownsMembersDialog(request)) await renderMembers(request);
          await renderDocs();
        } catch (error) {
          if (ownsMembersDialog(request)) membersError.textContent = error.message;
        }
      } }, 'Допустить ИИ-агента')));
    }
  } catch (error) {
    if (ownsMembersDialog(request)) membersError.textContent = error.message;
  }
}

async function dropMember(request, member) {
  if (!await confirmAction({title: 'Убрать доступ?', message: `${member.name} потеряет доступ к документу.`, action: 'Убрать доступ'})) return;
  if (!ownsMembersDialog(request)) return;
  const path = member.agent ? 'agent' : `members/${member.id}`;
  try {
    await api(`/api/documents/${request.id}/${path}`, { method: 'DELETE' });
    if (ownsMembersDialog(request)) await renderMembers(request);
    await renderDocs();
  } catch (error) {
    if (ownsMembersDialog(request)) membersError.textContent = error.message;
  }
}

boot().catch((error) => {
  $('auth').hidden = false;
  $('auth-error').textContent = `Не удалось связаться с сервером: ${error.message}`;
});
