// Страница документа: редактор SuperDoc в комнате совместной работы, участники, версии, выгрузка.
import { SuperDoc } from 'superdoc';
import { createHeadlessToolbar } from 'superdoc/headless-toolbar';
import 'superdoc/style.css';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { accessNotice, api, apiUrl, avatar, confirmAction, element, formatDate, initials, ROLE_NAMES } from './shared.js';
import { mountInvitations } from './invitations.js';
import { decideTogether, bindContractRecheck, listTrackedChanges, mountContractReview, readContractReview, watchReviewLinks } from './contract-review.js';
import { authorColor, cursorName, toolbarIcons } from './editor-appearance.js';
import { Editor } from 'superdoc/super-editor';
import { exportComments } from '../server/export.mjs';
import { isDiscussion, exportAgreed } from '../server/changes.mjs';

const $ = (id) => document.getElementById(id);
const setStatus = (text) => { if ($('status')) $('status').textContent = text; };
const params = new URLSearchParams(location.search);
const id = params.get('id');
const reviewId = params.get('review');
if (!id) location.replace('./');
if (reviewId && window.parent !== window) document.body.dataset.linkedReview = '';

function bindZoom(superdoc) {
  const out = $('zoom-out');
  const reset = $('zoom-reset');
  const increase = $('zoom-in');
  const fit = $('zoom-fit');
  const min = 40;
  const max = 200;
  function show(zoom, mode) {
    reset.textContent = Math.round(zoom) + '%';
    reset.setAttribute('aria-description', 'Текущий масштаб ' + reset.textContent);
    out.disabled = zoom <= min;
    increase.disabled = zoom >= max;
    fit.setAttribute('aria-pressed', String(mode === 'fit-width'));
  }
  out.onclick = () => superdoc.setZoom(Math.max(min, Math.round(superdoc.getZoom() - 10)));
  increase.onclick = () => superdoc.setZoom(Math.min(max, Math.round(superdoc.getZoom() + 10)));
  reset.onclick = () => superdoc.setZoom(100);
  fit.onclick = () => superdoc.setZoomMode('fit-width');
  reset.disabled = fit.disabled = false;
  show(superdoc.getZoom(), 'manual');
  return ({zoom, mode}) => show(zoom, mode);
}

const framed = window.parent !== window;
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// Обсуждение доступно только внутри оболочки, умеющей открыть чат рядом с документом.
window.addEventListener('message', event => {
  if (!framed || event.origin !== location.origin || event.source !== window.parent) return;
  if (event.data?.type !== 'pir-doc:discussion-ready') return;
  if (!document.body.hasAttribute('data-viewer')) $('discuss').hidden = $('preview-discuss').hidden = false;
});

function discussSelection(superdoc, status, version = null) {
  const state = superdoc?.activeEditor?.state;
  const selection = state?.selection;
  const text = selection && !selection.empty
    ? state.doc.textBetween(selection.from, selection.to, '\n').trim() : '';
  if (!text || text.length > 2000) {
    status.textContent = text ? 'Для цитаты выделите до 2 000 символов.' : 'Сначала выделите текст для обсуждения.';
    return;
  }
  window.parent.postMessage({type: 'pir-doc:discuss-selection', id, version, text, title: $('title').textContent}, location.origin);
}

for (const name of ['discuss', 'preview-discuss']) {
  $(name).addEventListener('mousedown', event => event.preventDefault());
}

function shareDocument(blob, name, version = null) {
  const file = new File([blob], name.replace(/[\\/\r\n]/gu, '_') + '.docx', {type: docxType});
  window.parent.postMessage({type: 'pir-doc:share-docx', file, version}, location.origin);
}

function bindVersionPreview() {
  const dialog = $('version-preview');
  const status = $('preview-status');
  const content = $('preview-content');
  const share = $('preview-share');
  share.hidden = !framed;
  let request;
  let preview;
  function cleanup() {
    request?.abort();
    preview?.destroy();
    preview = null;
    share.disabled = true;
    share.onclick = null;
    $('preview-discuss').disabled = true;
    $('preview-discuss').onclick = null;
    content.replaceChildren();
  }
  dialog.addEventListener('close', () => {if (!dialog.open) cleanup();});
  $('preview-close').onclick = () => dialog.close();
  return async version => {
    if (dialog.open) return;
    cleanup();
    const current = new AbortController();
    request = current;
    const url = apiUrl(`/api/documents/${id}/versions/${version.n}.docx`);
    $('preview-title').textContent = version.label;
    $('preview-date').textContent = formatDate(version.createdAt) + ' · Только чтение';
    $('preview-download').href = url;
    status.textContent = 'Загружаем версию…';
    dialog.showModal();
    const active = () => dialog.open && request === current && !current.signal.aborted;
    const failure = () => {if (active()) status.textContent = 'Не удалось открыть предпросмотр. Скачайте эту версию в DOCX.';};
    try {
      const response = await fetch(url, {signal: current.signal, cache: 'no-store'});
      if (!response.ok) throw new Error('Версия недоступна');
      const blob = await response.blob();
      if (!active()) return;
      share.disabled = false;
      share.onclick = () => {
        shareDocument(blob, `${$('title').textContent} — версия ${version.n}`, version.n);
        dialog.close();
      };
      preview = new SuperDoc({
        selector: '#preview-content',
        document: new File([blob], 'version.docx', {type: blob.type}),
        role: 'viewer',
        documentMode: 'viewing',
        telemetry: {enabled: false},
        onReady: ({superdoc}) => {
          if (!active()) return;
          $('preview-discuss').disabled = false;
          $('preview-discuss').onclick = () => discussSelection(superdoc, status, version.n);
          superdoc.setZoomMode('fit-width');
          status.textContent = '';
        },
        onContentError: failure,
        onException: failure,
      });
    } catch { failure(); }
  };
}

function bindStructureTools(superdoc, mode) {
  const brush = $('copy-format');
  const notice = $('format-status');
  const controls = [
    {button: brush, command: 'copy-format'},
    {button: $('bilingual-table'), command: 'table-insert', payload: {rows: 3, cols: 2}},
    {button: $('table-add-row'), command: 'table-add-row-after'},
  ];
  const toolbar = createHeadlessToolbar({ superdoc, commands: controls.map(({command}) => command) });
  let sample = null;
  const update = ({snapshot}) => {
    const active = Boolean(snapshot.commands['copy-format']?.active) && mode.value === 'editing';
    brush.setAttribute('aria-pressed', String(active));
    if (active) notice.textContent = 'Выделите фрагмент, к которому нужно применить форматирование.';
    else if (sample) {
      notice.textContent = '';
      sample = null;
    }
    for (const {button, command} of controls) {
      button.disabled = snapshot.commands[command]?.disabled !== false
        || mode.value === 'viewing' || (button === brush && mode.value !== 'editing');
    }
  };
  toolbar.subscribe(update);
  for (const {button, command, payload} of controls) {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.onclick = () => {
      const state = toolbar.getSnapshot().commands[command];
      if (button.disabled || state?.disabled !== false) return;
      if (button === brush && !state.active) {
        const {from, to} = superdoc.activeEditor.state.selection;
        if (!toolbar.execute(command)) return;
        sample = {from, to};
        return;
      }
      if (button === brush) {
        cancelBrush();
        return;
      }
      notice.textContent = toolbar.execute(command, payload) ? '' : 'Действие недоступно в текущей позиции.';
    };
  }
  function cancelBrush() {
    if (!sample || !toolbar.getSnapshot().commands['copy-format']?.active) return;
    const editor = superdoc.activeEditor;
    const {from, to} = editor.state.selection;
    editor.commands.setTextSelection(sample);
    toolbar.execute('copy-format');
    if (toolbar.getSnapshot().commands['copy-format']?.active) toolbar.execute('copy-format');
    editor.commands.setTextSelection({from, to});
  }
  brush.addEventListener('keydown', event => { if (event.key === 'Escape') cancelBrush(); });
  window.addEventListener('pagehide', event => { if (!event.persisted) toolbar.destroy(); });
  return () => {
    cancelBrush();
    update({snapshot: toolbar.getSnapshot()});
  };
}

function outlineEntries(editor, headings) {
  const paragraphs = new Map();
  if (headings.some(item => !item.text?.trim())) {
    // У некоторых импортированных стилей Word движок возвращает адрес
    // заголовка без текста. Тот же адрес хранится в атрибутах абзаца.
    editor.state.doc.descendants(node => {
      if (!node.isTextblock) return;
      const {paraId, sdBlockId, paragraphProperties} = node.attrs;
      const styleLevel = /^(?:heading|заголовок)\s*([1-9])$/iu.exec(paragraphProperties?.styleId ?? '');
      const paragraph = {text: node.textContent.trim(), level: styleLevel ? Number(styleLevel[1]) : null};
      if (paraId) paragraphs.set(paraId, paragraph);
      if (sdBlockId) paragraphs.set(sdBlockId, paragraph);
    });
  }
  return headings.map(item => {
    const paragraph = paragraphs.get(item.nodeId);
    return {...item, text: item.text?.trim() || paragraph?.text || '', level: paragraph?.level ?? item.level};
  }).filter(item => item.text);
}

// Внутренние записи рецензирования хранятся рядом с комментариями Word.
// В счётчик и переходы по обсуждениям входят только отдельные ветки.
function commentThreads(api) {
  const threads = [];
  let offset = 0;
  for (;;) {
    const page = api.comments.list({includeResolved: false, limit: 100, offset});
    threads.push(...page.items.filter(item => isDiscussion(item) && !item.parentCommentId));
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) return threads;
  }
}

// ошибка загрузки (нет доступа, документ удалён) показывается на странице, а не глушит её
async function main() {
  const [doc, me] = [await api(`/api/documents/${id}`), await api('/api/users/me')];
  const canEdit = ['owner', 'editor'].includes(doc.myRole);
  const canDownload = canEdit || doc.myRole === 'suggester';
  $('download').hidden = !canDownload;
  if (!canDownload) {
    document.body.dataset.viewer = '';
    // Ограждаем стандартные пути копирования. Это защита от случайной передачи,
    // текст всё равно необходим браузеру для отображения.
    const restrict = event => {
      if (event.target.closest?.('input,textarea')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setStatus('В режиме наблюдения копирование документа отключено.');
    };
    for (const type of ['copy', 'cut', 'dragstart']) document.addEventListener(type, restrict, true);
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && ['KeyC', 'KeyX', 'KeyP'].includes(event.code)) restrict(event);
    }, true);
    const mark = element('div', {class: 'viewer-mark', 'aria-hidden': 'true'});
    const sheet = element('div');
    const label = me.name + ' · ' + me.id.slice(0, 8);
    for (let i = 0; i < 36; i++) sheet.append(element('span', {text: label}));
    mark.append(sheet);
    $('editor').before(mark);
  }
  const contractReview = doc.reviewKey ? await readContractReview(reviewId, doc).catch(error => {
    if (reviewId) {
      $('contract-review').hidden = false;
      $('contract-review-status').textContent = error.message;
    }
    return null;
  }) : null;
  // роли SuperDoc: editor, suggester, viewer; владельцу и редактору — editor (только он принимает чужие правки)
  const editorRole = canEdit ? 'editor' : doc.myRole;
  const user = {id: me.id, name: me.name, email: me.email || `${me.id}@pir-doc.local`};
  user.color = authorColor(user);
  document.title = `${doc.title} — πR Doc`;
  $('title').textContent = doc.title;
  $('title').title = doc.title;

  // наблюдатель читает; право предложений — правки и комментарии; редактор меняет текст сам
  const baseMode = doc.myRole === 'viewer' ? 'viewing' : doc.myRole === 'suggester' ? 'suggesting' : 'editing';

  const ydoc = new Y.Doc();
  const ticketPath = `/api/documents/${id}/collab-token`;
  const unavailable = error => error.status === 404 && error.code === 'DOCUMENT_UNAVAILABLE';
  let first = await api(ticketPath);
  const {wsUrl} = first;
  let retry, delay = 1000, closed = false, saving = false;
  // Hocuspocus запрашивает билет при каждом открытии сокета. Сохраняем тот же
  // Y.Doc с локальными правками, даже если доступ к шлюзу временно пропал.
  const provider = new HocuspocusProvider({
    url: wsUrl, name: id, document: ydoc, broadcast: false,
    token: async () => {
      let ticket;
      try {
        ticket = first ?? await api(ticketPath, {signal: AbortSignal.timeout(10000)});
      } catch (error) {
        // Шлюз может потерять код завершения WebSocket. Только явный ответ
        // сервера документа отличает отзыв от обрыва связи или истечения входа.
        if (unavailable(error)) closeAccess('ended');
        throw error;
      }
      first = null;
      if (!ticket?.token) throw new Error('Не получен билет комнаты.');
      if (ticket.userId !== me.id || ticket.role !== doc.myRole) {
        closeAccess('changed');
        throw new Error('Пользователь или права изменились.');
      }
      if (ticket.wsUrl !== wsUrl) throw new Error('Изменился адрес комнаты.');
      return ticket.token;
    },
  });
  function closeAccess(reason) {
    if (closed) return;
    closed = true;
    clearTimeout(retry);
    window.__ready = false;
    document.title = 'πR Doc';
    // Убираем текст и диалоги до перехода, даже если сеть уже недоступна.
    const editor = window.__superdoc;
    delete window.__superdoc;
    document.body.replaceChildren(accessNotice(reason));
    try {
      provider.destroy();
      editor?.destroy();
      ydoc.destroy();
    } finally {
      location.replace('./?access=' + reason);
    }
  }
  provider.on('close', ({event}) => {
    if (event?.code === 4403 && event.reason === 'document-access-ended') closeAccess('ended');
  });
  const ready = () => provider.isAuthenticated && provider.synced && !closed;
  // Наблюдатель не отправляет правок. Служебным обновлениям Yjs в его
  // комнате сервер не выдаёт подтверждений записи.
  const pendingEdits = () => !closed && doc.myRole !== 'viewer' && provider.hasUnsyncedChanges;
  function showSync() {
    if (closed) return;
    $('sync-status').textContent = !ready() ? 'Нет связи с документом' :
      pendingEdits() ? 'Отправляем изменения…' : 'Синхронизировано';
    $('save-version').disabled = saving || !ready() || !canEdit || !window.__ready;
    if (!ready() && $('status').textContent === 'Версия сохранена.') setStatus('');
  }
  // При ошибке получения билета библиотека сама прекращает переподключения.
  // Повторяем обычный вход с растущей паузой, не меняя срок действия билета.
  provider.on('authenticationFailed', () => {
    showSync();
    if (closed || retry) return;
    retry = setTimeout(() => {
      retry = null;
      if (!closed && !ready()) void provider.connect();
    }, delay);
    delay = Math.min(30000, 2 * delay);
  });
  provider.on('synced', ({state}) => {
    if (state) { clearTimeout(retry); retry = null; delay = 1000; }
    showSync();
  });
  for (const event of ['authenticated', 'status', 'close', 'unsyncedChanges']) provider.on(event, showSync);
  window.addEventListener('pagehide', event => {
    if (!closed && !event.persisted) { closed = true; clearTimeout(retry); provider.destroy(); }
  });
  window.addEventListener('beforeunload', event => {
    if (pendingEdits()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  const mode = $('document-mode');
  for (const option of mode.options) {
    option.hidden = option.disabled = !canEdit && option.value !== 'viewing' && option.value !== baseMode;
  }
  mode.value = baseMode;
  let refreshTools = () => {};
  function setMode() {
    refreshTools();
    mode.dataset.mode = mode.value;
    window.__superdoc?.setDocumentMode(mode.value);
  }
  mode.dataset.mode = mode.value;
  mode.onchange = setMode;
  const comments = $('comments-list');
  const commentsToggle = $('comments-toggle');
  const panel = $('panel');
  const panelToggle = $('panel-toggle');
  const invitations = mountInvitations($('invite-box'));
  const previewVersion = bindVersionPreview();
  const outline = $('outline-panel');
  const outlineToggle = $('outline-toggle');
  const outlineStatus = $('outline-status');
  const changesPanel = $('changes-list');
  const changesToggle = $('changes-toggle');
  const changeEntries = $('changes-entries');
  const changeStatus = $('changes-status');
  const groups = ydoc.getMap('change-groups');
  let undoManager;
  let transactionOrigin;
  groups.observe(() => { visibleChanges = undefined; renderTrackedChanges(); });
  let visibleChanges;
  let outlineRevision;
  let outlineTimer;
  let activeHeading;
  let refreshZoom = () => {};
  function renderOutline() {
    const editor = window.__superdoc?.activeEditor;
    if (outline.hidden || !editor) return;
    let info;
    try { info = editor.doc.info({}); }
    catch { outlineStatus.textContent = 'Не удалось прочитать заголовки документа.'; return; }
    const {outline: headings, revision} = info;
    if (revision === outlineRevision) return;
    outlineRevision = revision;
    const list = $('outline-list');
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.heading : null;
    const entries = outlineEntries(editor, headings);
    list.replaceChildren(...entries.map(({text, level, nodeId}) => element('li', {
      style: `--outline-indent:${Math.max(0, Math.min(5, level - 1))}`,
    }, element('button', {type: 'button', class: 'outline-link', 'data-heading': nodeId,
      'aria-current': nodeId === activeHeading ? 'location' : 'false', onclick: async event => {
        const button = event.currentTarget;
        try {
          if (!await window.__superdoc.navigateTo({kind: 'block', nodeId})) throw new Error('Заголовок переместился');
          activeHeading = nodeId;
          list.querySelector('[aria-current="location"]')?.setAttribute('aria-current', 'false');
          button.setAttribute('aria-current', 'location');
          outlineStatus.textContent = '';
          if (window.matchMedia('(max-width: 760px)').matches) {
            showOutline(false);
            if (document.activeElement === button) $('editor').closest('.document-scroll').focus({preventScroll: true});
          }
        } catch { outlineStatus.textContent = 'Не удалось перейти к заголовку. Откройте оглавление ещё раз.'; }
      }}, text))));
    outlineStatus.textContent = entries.length ? '' : 'Оглавление появится, когда в документе будут заголовки.';
    if (focused) list.querySelector(`[data-heading="${CSS.escape(focused)}"]`)?.focus({preventScroll: true});
  }
  function showOutline(open) {
    outline.hidden = !open;
    outlineToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      showPanel(false);
      showComments(false);
      showChanges(false);
      outlineRevision = undefined;
      renderOutline();
    }
  }
  outlineToggle.onclick = () => {
    showOutline(outline.hidden);
    if (!outline.hidden) $('outline-close').focus();
  };
  $('outline-close').onclick = () => {
    showOutline(false);
    $('doc-more').querySelector('summary').focus();
  };
  outline.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      $('outline-close').click();
    }
  });
  function showPanel(open) {
    panel.hidden = !open;
    panelToggle.setAttribute('aria-expanded', String(open));
    if (open) { showOutline(false); showChanges(false); showComments(false); }
    else invitations.close();
  }
  function showComments(open) {
    if (open === !comments.hidden) return;
    comments.hidden = !open;
    commentsToggle.setAttribute('aria-pressed', String(open));
    if (open) {
      showPanel(false);
      showOutline(false);
      showChanges(false);
      window.__superdoc.addCommentsList(comments);
    } else {
      window.__superdoc.removeCommentsList();
    }
  }
  commentsToggle.onclick = () => showComments(comments.hidden);
  const changeLabels = {insert: 'Вставка', delete: 'Удаление', replace: 'Замена', format: 'Форматирование', move: 'Перемещение',
    insertion: 'Вставка', deletion: 'Удаление', replacement: 'Замена', formatting: 'Форматирование'};
  function renderTrackedChanges() {
    const superdoc = window.__superdoc;
    if (changesPanel.hidden || !superdoc?.activeEditor?.doc) return;
    const changes = listTrackedChanges(superdoc.activeEditor.doc);
    const signature = JSON.stringify(changes.map(item => [item.id, item.type, item.excerpt, item.insertedText,
      item.deletedText, item.formattingDeltaSummary, item.author, item.authorEmail]));
    if (visibleChanges === signature) return;
    visibleChanges = signature;
    const focused = changeEntries.contains(document.activeElement) ? document.activeElement.dataset.change : null;
    const body = new Set(listTrackedChanges(superdoc.activeEditor.doc, {kind: 'story', storyType: 'body'}).map(item => item.id));
    const selected = new Set();
    const groupFor = new Map();
    for (const [key, ids] of groups) {
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > 200 || new Set(ids).size !== ids.length ||
          !ids.every(id => body.has(id) && !groupFor.has(id))) continue;
      for (const id of ids) groupFor.set(id, key);
    }
    const combine = $('combine-changes');
    combine.hidden = !canEdit || body.size < 2;
    combine.disabled = true;
    combine.onclick = () => {
      if (selected.size < 2) return;
      if (selected.size > 200) { changeStatus.textContent = 'За раз можно объединить до 200 правок.'; return; }
      const ids = [...selected];
      groups.set(ids[0], ids);
    };
    const seen = new Set();
    changeEntries.replaceChildren(...changes.map(item => {
      const name = item.author || 'Автор не указан';
      const kind = changeLabels[item.type] || 'Изменение';
      const color = authorColor({name: item.author, email: item.authorEmail});
      const excerpt = item.insertedText || item.deletedText || item.excerpt || item.formattingDeltaSummary;
      const key = groupFor.get(item.id);
      const group = key && groups.get(key);
      const first = group && !seen.has(key);
      if (group) seen.add(key);
      const choose = !group && canEdit && body.size > 1 && body.has(item.id)
        ? element('input', {type: 'checkbox', 'aria-label': 'Включить в группу — ' + (excerpt || kind), onchange(event) {
          if (event.target.checked) selected.add(item.id); else selected.delete(item.id);
          combine.disabled = selected.size < 2;
        }}) : null;
      const decision = (title, value) => element('button', {type: 'button', onclick: () => {
        if (groups.get(key) !== group) return;
        try {
          decideTogether(superdoc.activeEditor, group, value, undoManager, transactionOrigin);
          updateReview();
        } catch (error) { changeStatus.textContent = error.message; }
      }}, title);
      const actions = first && canEdit ? element('div', {class: 'group-actions'},
        decision('Принять группу', 'accept'), decision('Отклонить группу', 'reject'),
        element('button', {onclick: () => groups.delete(key)}, 'Разъединить')) : null;
      return element('li', {}, choose, group ? element('span', {class: 'note', text:
        'Группа ' + ([...seen].indexOf(key) + 1) + ' · ' + (group.indexOf(item.id) + 1) + ' из ' + group.length}) : null,
        actions, element('button', {type: 'button', class: 'outline-link change-link', 'data-change': item.id,
        style: `--author-color:${color}`,
        onclick: async () => {
          if (!await superdoc.navigateTo(item.address).catch(() => false)) changeStatus.textContent = 'Правка уже обработана или переместилась.';
        }},
        element('span', {class: 'author-avatar', 'aria-hidden': 'true', text: initials(item.author) || '•'}),
        element('span', {class: 'change-details'},
          element('strong', {text: name}),
          element('span', {class: 'note change-kind', text: kind}),
          excerpt ? element('span', {class: 'change-excerpt', text: excerpt}) : null)));
    }));
    changeStatus.textContent = changes.length ? '' : 'Открытых правок в документе нет.';
    if (focused) changeEntries.querySelector(`[data-change="${CSS.escape(focused)}"]`)?.focus({preventScroll: true});
  }
  function showChanges(open) {
    changesPanel.hidden = !open;
    changesToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      showPanel(false);
      showOutline(false);
      showComments(false);
      visibleChanges = undefined;
      renderTrackedChanges();
    }
  }
  changesToggle.onclick = () => showChanges(changesPanel.hidden);
  $('changes-close').onclick = () => {showChanges(false); changesToggle.focus();};
  $('panel-close').onclick = () => {
    showPanel(false);
    panelToggle.focus();
  };
  let reviewTimer;
  let reviewLinks;
  const review = [
    { field: 'comments', counter: commentsToggle, next: $('next-comment'), label: 'Комментарии', offset: 0 },
    { field: 'trackChanges', counter: changesToggle, next: $('next-change'), label: 'Правки', offset: 0 },
  ];
  let threads = [];
  function updateReview() {
    clearTimeout(reviewTimer);
    reviewTimer = setTimeout(() => {
      const current = window.__superdoc?.activeEditor?.doc;
      if (!current) return;
      for (const item of review) {
        try {
          if (item.field === 'comments') threads = commentThreads(current);
          const total = item.field === 'comments' ? threads.length : current[item.field].list({limit: 1, in: 'all'}).total;
          item.counter.textContent = `${item.label} · ${total}`;
          item.counter.setAttribute('aria-description', `Количество: ${total}`);
          item.next.disabled = total === 0;
        } catch { item.next.disabled = true; }
      }
      if (!changesPanel.hidden) {
        try { renderTrackedChanges(); }
        catch { changeStatus.textContent = 'Не удалось прочитать список правок.'; }
      }
      if (canEdit) void reviewLinks?.reconcile();
    }, 250);
  }
  for (const item of review) item.next.onclick = async () => {
    const superdoc = window.__superdoc;
    const directory = superdoc?.activeEditor?.doc?.[item.field];
    if (!directory) return;
    try {
      if (item.field === 'comments') {
        const next = threads[item.offset] ?? threads[0];
        if (next) {
          item.offset = (threads.indexOf(next) + 1) % threads.length;
          superdoc.scrollToComment(next.address.entityId);
        }
        return;
      }
      const {items, total} = directory.list({limit: 1, offset: item.offset, in: 'all'});
      const next = items[0] ?? (total ? directory.list({limit: 1, in: 'all'}).items[0] : null);
      item.offset = items.length ? (item.offset + 1) % total : total > 1 ? 1 : 0;
      if (next) await superdoc.navigateTo(next.address);
    } catch { updateReview(); }
  };
  provider.on('synced', ({ state }) => {
    if (closed || !state || window.__superdoc) return;
    window.__superdoc = new SuperDoc({
      selector: '#editor',
      documentMode: baseMode,
      role: editorRole,
      user,
      layoutEngineOptions: {presence: {enabled: true, showLabels: true, highlightOpacity: .2, labelFormatter: cursorName}},
      modules: {
        collaboration: { ydoc, provider },
        trackChanges: {authorColors: {resolve: authorColor}},
        comments: {displayMode: 'auto', compactMeasurementSelector: '.document-scroll', compactBreakpointPx: 1100},
        toolbar: { selector: '#toolbar', responsiveToContainer: true, icons: toolbarIcons,
          excludeItems: ['copyFormat', 'documentMode', 'zoom'] },
      },
      // телеметрия SuperDoc (события открытия документа на ingest.superdoc.dev) выключена: данные не уходят из контура
      telemetry: { enabled: false },
      onReady: ({superdoc}) => {
        if (closed) return;
        refreshTools = bindStructureTools(superdoc, mode);
        refreshZoom = bindZoom(superdoc);
        const narrow = window.matchMedia('(max-width: 760px)');
        const fitSheet = window.matchMedia('(max-width: 880px)');
        const more = $('doc-more');
        const context = document.querySelector('.editor-context');
        const structure = context.querySelector('.structure-controls');
        const layout = () => {
          more.open = false;
          if (narrow.matches) {
            more.querySelector('div').append(structure);
          } else context.prepend(structure);
        };
        layout();
        narrow.addEventListener('change', layout);
        // Панель версий меняет ширину листа без изменения ширины окна.
        // Ручной выбор масштаба действует до явной команды «По ширине».
        const viewport = $('editor').closest('.document-scroll');
        let manualZoom = false;
        let width = 0;
        for (const id of ['zoom-reset','zoom-in','zoom-out']) {
          $(id).addEventListener('click', () => { manualZoom = true; });
        }
        $('zoom-fit').addEventListener('click', () => { manualZoom = false; });
        const adaptSheet = () => {
          if (!viewport.clientWidth || manualZoom) return;
          const previous = width;
          width = viewport.clientWidth;
          if (previous !== width && (fitSheet.matches || width < 880 || $('zoom-fit').getAttribute('aria-pressed') === 'true')) {
            superdoc.setZoomMode('fit-width');
          }
        };
        adaptSheet();
        fitSheet.addEventListener('change', adaptSheet);
        const sizes = new ResizeObserver(adaptSheet);
        sizes.observe(viewport);
        window.addEventListener('pagehide', event => {
          if (event.persisted) return;
          sizes.disconnect();
          fitSheet.removeEventListener('change', adaptSheet);
        }, {once:true});
        document.addEventListener('keydown', event => {
          if (more.open && event.key === 'Escape') {
            event.preventDefault();
            more.open = false;
            more.querySelector('summary').focus();
          }
        });
        document.addEventListener('click', event => {
          if (!more.contains(event.target) || event.target.closest('button')) more.open = false;
        });
        document.addEventListener('focusin', event => {
          if (!more.contains(event.target)) more.open = false;
        });
        outlineToggle.disabled = false;
        window.__ready = true;
        showSync();
        mode.disabled = doc.myRole === 'viewer';
        commentsToggle.disabled = false;
        changesToggle.disabled = false;
        $('download').disabled = !canDownload;
        $('share-document').disabled = !canDownload;
        $('discuss').disabled = !canDownload;
        if (!canDownload) $('discuss').hidden = true;
        $('discuss').onclick = () => discussSelection(superdoc, $('status'));
        $('download-final').disabled = !canEdit;
        updateReview();
        const editor = superdoc.activeEditor;
        undoManager = editor.state.plugins.map(plugin => plugin.getState(editor.state)?.undoManager).find(Boolean);
        transactionOrigin = editor.state.plugins.find(plugin => {
          const state = plugin.getState(editor.state);
          return state?.doc === ydoc && state.binding;
        })?.spec.key;
        if (doc.reviewKey) {
          const clocks = () => Y.decodeStateVector(Y.encodeStateVector(ydoc));
          // Карточка может прийти по HTTP раньше фрагментов по WebSocket.
          reviewLinks = watchReviewLinks(doc.id, editor, canEdit, api, {
            journal: ydoc.getMap('review-recovery'), userId: me.id, groups,
            current: () => [ydoc.clientID, clocks().get(ydoc.clientID)],
            includes: version => !version || (clocks().get(version[0]) ?? 0) >= version[1],
          }, undoManager, transactionOrigin);
          void reviewLinks.reconcile();
        }
        if (contractReview?.finding) {
          superdoc.setZoomMode('fit-width');
          mountContractReview({superdoc, context: contractReview, links: reviewLinks, mode, switchMode: setMode,
            open: Boolean(contractReview.finding.suggestion), canEdit, canSuggest: doc.myRole !== 'viewer', onChange: updateReview, view: {
            panel: $('contract-review'), heading: $('contract-review-heading'), suggestion: $('contract-review-suggestion'),
            status: $('contract-review-status'), go: $('contract-review-go'), apply: $('contract-review-apply'), editor: $('editor'),
            accept: $('contract-review-accept'), reject: $('contract-review-reject'),
          }});
        }
        if (contractReview && canEdit) {
          bindContractRecheck({superdoc, documentId: doc.id, context: contractReview,
            button: $('contract-recheck'), resultLink: $('contract-recheck-result'), show: setStatus, api});
        }
      },
      onZoomChange: event => refreshZoom(event),
      onEditorUpdate: () => {
        if (closed) return;
        updateReview();
        if (!outline.hidden) {
          clearTimeout(outlineTimer);
          outlineTimer = setTimeout(renderOutline, 250);
        }
      },
      onCommentsUpdate: updateReview,
      onAwarenessUpdate: ({ states }) => {
        if (closed) return;
        const participants = new Map(states.filter(state => typeof state.name === 'string' && state.name.trim())
          .map(state => [typeof state.email === 'string' && state.email ? state.email : state.name, state]));
        $('peers').replaceChildren(...[...participants.values()].map(peer => element('span', {
          class: 'author-avatar', title: peer.name, role: 'img', 'aria-label': peer.name,
          style: `--author-color:${authorColor(peer)}`, text: initials(peer.name),
        })));
      },
    });
  });

  // ---- выгрузка ----
  async function withComments(superdoc) {
    const source = await superdoc.export({triggerDownload: false, isFinalDoc: false, commentsType: 'external'});
    return new Blob([exportComments(new Uint8Array(await source.arrayBuffer()))], {type: docxType});
  }
  function saveFile(file, name) {
    if (closed) return;
    const url = URL.createObjectURL(file);
    element('a', {href: url, download: name}).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function chooseVersion() {
    // За время работы другой сотрудник мог добавить версию или изменить документ.
    const fresh = await api(`/api/documents/${id}`);
    if (closed) return;
    const last = fresh.versions.at(-1);
    const connected = ready();
    if (last && fresh.currentVersion === last.n && connected && !pendingEdits()) return last;

    const dialog = $('download-dialog');
    const save = $('download-save');
    const previous = $('download-previous');
    const hint = !canEdit ? 'Новые версии сохраняют владелец и редакторы.' :
      !connected ? 'Для сохранения дождитесь восстановления связи.' : '';
    $('download-heading').textContent = last ? 'Какую версию скачать?' : 'Сохранённых версий пока нет';
    $('download-info').textContent = [
      last ? `Версия ${last.n} сохранена ${formatDate(last.createdAt)}. Последние правки могут в неё не входить.` :
        'Для скачивания нужна первая сохранённая версия.', hint,
    ].filter(Boolean).join(' ');
    previous.hidden = !last;
    if (last) previous.textContent = `Скачать версию ${last.n}`;
    save.hidden = !canEdit || !connected;
    dialog.returnValue = '';
    const dismissed = new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
    dialog.showModal();
    await dismissed;
    if (closed) return;
    if (dialog.returnValue === 'save' && canEdit) return saveVersion();
    if (dialog.returnValue === 'previous') return last;
  }

  $('download').onclick = async () => {
    const button = $('download');
    if (closed || !canDownload || button.disabled) return;
    button.disabled = true;
    try {
      const version = await chooseVersion();
      if (closed || !version) return;
      // Запрашиваем именно выбранный номер, даже если за это время появилась ещё одна версия.
      const res = await fetch(apiUrl(`/api/documents/${id}/versions/${version.n}.docx`), {cache:'no-store'});
      if (!res.ok) {
        const info = await res.json().catch(() => null);
        throw Object.assign(new Error(info?.error || `HTTP ${res.status}`), {status:res.status, code:info?.code});
      }
      const bytes = await res.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      if (version.bytes !== bytes.byteLength || hash !== version.sha256) {
        throw new Error('Полученный файл не совпадает с сохранённой версией.');
      }
      saveFile(new Blob([bytes], {type:docxType}), `${doc.title}-${version.n}.docx`);
    } catch (error) {
      if (unavailable(error)) return closeAccess('ended');
      setStatus(`Не удалось скачать DOCX: ${error.message}`);
    } finally { button.disabled = false; }
  };

  $('download-final').hidden = !canEdit;
  $('download-final').onclick = async () => {
    if (closed || !canEdit) return;
    const action = $('download-final');
    action.disabled = true;
    try {
      const superdoc = window.__superdoc;
      const revision = superdoc.activeEditor.state.doc;
      const dialog = $('export-dialog');
      const pending = listTrackedChanges(superdoc.activeEditor.doc).length;
      $('export-count').textContent = 'Предложений без решения — ' + pending + '. Документ в редакторе не изменится.';
      dialog.querySelector('form').reset();
      dialog.returnValue = '';
      $('export-cancel').onclick = () => dialog.close();
      const dismissed = new Promise(resolve => dialog.addEventListener('close', resolve, {once: true}));
      dialog.showModal();
      await dismissed;
      if (closed || dialog.returnValue !== 'save') return;
      if (revision !== superdoc.activeEditor.state.doc) throw new Error('Текст изменился. Проверьте документ и выберите редакцию заново.');
      const edition = dialog.querySelector(':checked').value;
      const source = edition === 'proposed' ? await superdoc.export({triggerDownload: false, isFinalDoc: true, commentsType: 'clean'})
        : await withComments(superdoc);
      const file = edition === 'agreed'
        ? new Blob([await exportAgreed(await source.arrayBuffer(), Editor)], {type: docxType}) : source;
      const suffix = {markup: ' (с разметкой)', proposed: ' (все предложения)', agreed: ' (согласованная редакция)'}[edition];
      saveFile(file, `${doc.title}${suffix}.docx`);
    } catch (error) {
      setStatus(`Не удалось подготовить копию: ${error.message}`);
    } finally { action.disabled = false; }
  };
  const share = $('share-document');
  share.hidden = !framed || !canDownload;
  share.onclick = async () => {
    if (!canDownload) return;
    share.disabled = true;
    try {
      const file = await withComments(window.__superdoc);
      if (closed) return;
      shareDocument(file, `${doc.title} — с правками`);
    } catch (error) {
      setStatus(`Не удалось подготовить DOCX: ${error.message}`);
    } finally {share.disabled = false;}
  };

  // ---- версии ----
  $('save-version').hidden = !canEdit;
  $('save-version').onclick = () => saveVersion();
  async function saveVersion() {
    if (closed || saving || !canEdit) return;
    if (!ready()) return setStatus('Нет связи с документом. Попробуйте сохранить ещё раз.');
    saving = true;
    showSync();
    try {
      // Маркер следует за изменениями по тому же каналу, в том числе за чистым удалением.
      // Вектор состояния сам по себе удаление может не отличить.
      const barriers = ydoc.getMap('save-barriers');
      const barrier = crypto.randomUUID();
      let version;
      barriers.set(barrier, true);
      setStatus('Проверяем доставку правок…');
      try {
        version = await api(`/api/documents/${id}/versions`, {method: 'POST', body: {barrier}});
      } finally { barriers.delete(barrier); }
      await renderVersions();
      setStatus('Версия сохранена.');
      return version;
    } catch (error) {
      if (unavailable(error)) return closeAccess('ended');
      setStatus(`Не удалось сохранить версию: ${error.message}`);
    } finally {
      saving = false;
      showSync();
    }
  }
  async function renderVersions() {
    const versions = await api(`/api/documents/${id}/versions`);
    $('versions').replaceChildren(
      ...(versions.length
        ? [...versions].reverse().map(v => element('li', {class: 'version-entry'},
          element('div', {}, element('strong', {text: v.label}), element('time', {class: 'note', datetime: v.createdAt, text: formatDate(v.createdAt)})),
          canDownload ? element('button', {type: 'button', class: 'link', 'aria-label': `Предпросмотр: ${v.label}`, onclick: () => void previewVersion(v)}, 'Предпросмотр') : null))
        : [element('li', { class: 'note', text: 'Версий пока нет.' })]),
    );
  }

  // ---- панель и участники ----
  panelToggle.onclick = async () => {
    const open = panel.hidden;
    showPanel(open);
    if (open) {
      showComments(false);
      $('panel-close').focus();
      try { await Promise.all([renderMembers(), renderVersions()]); } catch (error) { $('panel-error').textContent = error.message; }
    }
  };
  panelToggle.disabled = false;
  async function renderMembers() {
    const fresh = await api(`/api/documents/${id}`);
    const manage = ['owner', 'editor'].includes(fresh.myRole);
    if (manage && !panel.hidden) invitations.open(id);
    else invitations.close();
    const drop = member => async () => {
      if (!await confirmAction({title: 'Убрать доступ?', message: `${member.name} потеряет доступ к документу.`, action: 'Убрать доступ'})) return;
      try {
        await api(`/api/documents/${id}/${member.id === fresh.myAgentId ? 'agent' : `members/${member.id}`}`, { method: 'DELETE' });
        await renderMembers();
      } catch (error) {
        $('panel-error').textContent = error.message;
      }
    };
    const rows = fresh.members.map((member) =>
      element('li', {}, avatar(member), element('span', { class: 'member-name', text: member.agent ? `${member.name} (ИИ)` : member.name }),
        element('span', { class: 'pill', 'data-role': member.role, text: ROLE_NAMES[member.role] }),
        manage && (member.id === fresh.myAgentId || (fresh.myRole === 'owner' && member.id !== me.id)) ?
          element('button', { class: 'link danger', 'aria-label': `Убрать доступ: ${member.name}`, onclick: drop(member) }, 'Убрать') : null));
    if (manage && !fresh.members.some((member) => member.id === fresh.myAgentId)) {
      rows.push(element('li', {}, element('span', { class: 'note', style: 'flex:1', text: 'ИИ-агент не допущен к документу.' }), element('button', { class: 'link', onclick: async () => { await api(`/api/documents/${id}/agent`, { method: 'POST', body: {} }); await renderMembers(); } }, 'Допустить агента')));
    }
    $('member-list').replaceChildren(...rows);
  }
}

main().catch((error) => {
  setStatus(`Не удалось открыть документ: ${error.message}`);
  $('toolbar').replaceChildren();
  for (const name of ['document-mode', 'comments-toggle', 'next-comment', 'next-change', 'download', 'discuss', 'share-document', 'download-final', 'save-version', 'panel-toggle']) $(name).hidden = true;
});
