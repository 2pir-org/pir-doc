// Страница документа: редактор SuperDoc в комнате совместной работы, участники, версии, выгрузка.
import { SuperDoc } from 'superdoc';
import { createHeadlessToolbar } from 'superdoc/headless-toolbar';
import 'superdoc/style.css';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { api, apiUrl, avatar, confirmAction, element, formatDate, initials, ROLE_NAMES } from './shared.js';
import { mountInvitations } from './invitations.js';
import { bindContractRecheck, listTrackedChanges, mountContractReview, readContractReview, watchReviewLinks } from './contract-review.js';
import { authorColor, cursorName, toolbarIcons } from './editor-appearance.js';
import { isDiscussion } from '../server/changes.mjs';

const $ = (id) => document.getElementById(id);
const setStatus = (text) => { $('status').textContent = text; };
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

const embedded = window.parent !== window;
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// Обсуждение доступно только внутри оболочки, умеющей открыть чат рядом с документом.
window.addEventListener('message', event => {
  if (!embedded || event.origin !== location.origin || event.source !== window.parent) return;
  if (event.data?.type !== 'paralegal:discussion-ready') return;
  $('discuss').hidden = $('preview-discuss').hidden = false;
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
  window.parent.postMessage({type: 'paralegal:discuss-selection', id, version, text, title: $('title').textContent}, location.origin);
}

for (const name of ['discuss', 'preview-discuss']) {
  $(name).addEventListener('mousedown', event => event.preventDefault());
}

function shareDocument(blob, name, version = null) {
  const file = new File([blob], name.replace(/[\\/\r\n]/gu, '_') + '.docx', {type: docxType});
  window.parent.postMessage({type: 'paralegal:share-docx', file, version}, location.origin);
}

function bindVersionPreview() {
  const dialog = $('version-preview');
  const status = $('preview-status');
  const content = $('preview-content');
  const share = $('preview-share');
  share.hidden = !embedded;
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
  const user = {id: me.id, name: me.name, email: me.email || `${me.id}@svod.local`};
  user.color = authorColor(user);
  document.title = `${doc.title} — πR Doc`;
  $('title').textContent = doc.title;
  $('title').title = doc.title;

  // наблюдатель читает; право предложений — правки и комментарии; редактор меняет текст сам
  const baseMode = doc.myRole === 'viewer' ? 'viewing' : doc.myRole === 'suggester' ? 'suggesting' : 'editing';

  const ydoc = new Y.Doc();
  const { token, wsUrl } = await api(`/api/documents/${id}/collab-token`);
  const provider = new HocuspocusProvider({ url: wsUrl, name: id, document: ydoc, token });
  provider.on('status', ({ status }) => setStatus(status === 'connected' ? '' : status === 'connecting' ? 'соединение…' : 'связь с сервером потеряна, переподключение…'));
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
    changeEntries.replaceChildren(...changes.map(item => {
      const name = item.author || 'Автор не указан';
      const kind = changeLabels[item.type] || 'Изменение';
      const color = authorColor({name: item.author, email: item.authorEmail});
      const excerpt = item.insertedText || item.deletedText || item.excerpt || item.formattingDeltaSummary;
      return element('li', {}, element('button', {type: 'button', class: 'outline-link change-link', 'data-change': item.id,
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
    if (!state || window.__superdoc) return;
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
        mode.disabled = doc.myRole === 'viewer';
        commentsToggle.disabled = false;
        changesToggle.disabled = false;
        $('download').disabled = !canDownload;
        $('share-document').disabled = !canDownload;
        $('discuss').disabled = false;
        $('discuss').onclick = () => discussSelection(superdoc, $('status'));
        $('download-final').disabled = $('save-version').disabled = !canEdit;
        updateReview();
        if (doc.reviewKey) {
          const clocks = () => Y.decodeStateVector(Y.encodeStateVector(ydoc));
          const editor = superdoc.activeEditor;
          const undoManager = editor.state.plugins.map(plugin => plugin.getState(editor.state)?.undoManager).find(Boolean);
          const sync = editor.state.plugins.find(plugin => {
            const state = plugin.getState(editor.state);
            return state?.doc === ydoc && state.binding;
          });
          // Карточка может прийти по HTTP раньше фрагментов по WebSocket.
          reviewLinks = watchReviewLinks(doc.id, editor, canEdit, api, {
            current: () => [ydoc.clientID, clocks().get(ydoc.clientID)],
            includes: version => !version || (clocks().get(version[0]) ?? 0) >= version[1],
          }, undoManager, sync?.spec.key);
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
        updateReview();
        if (!outline.hidden) {
          clearTimeout(outlineTimer);
          outlineTimer = setTimeout(renderOutline, 250);
        }
      },
      onCommentsUpdate: updateReview,
      onAwarenessUpdate: ({ states }) => {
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
  const download = async (final) => {
    if (!canDownload || (final && !canEdit)) return;
    const action = $(final ? 'download-final' : 'download');
    action.disabled = true;
    try {
      const file = await window.__superdoc.export({ triggerDownload: false, isFinalDoc: final, commentsType: final ? 'clean' : 'external' });
      const url = URL.createObjectURL(file);
      element('a', { href: url, download: `${doc.title}${final ? ' (чистовик)' : ''}.docx` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      setStatus(`Не удалось скачать DOCX: ${error.message}`);
    } finally {
      action.disabled = false;
    }
  };
  $('download').onclick = () => download(false);
  const share = $('share-document');
  share.hidden = !embedded || !canDownload;
  share.onclick = async () => {
    if (!canDownload) return;
    share.disabled = true;
    try {
      const file = await window.__superdoc.export({triggerDownload: false, isFinalDoc: false, commentsType: 'external'});
      shareDocument(file, `${doc.title} — с правками`);
    } catch (error) {
      setStatus(`Не удалось подготовить DOCX: ${error.message}`);
    } finally {share.disabled = false;}
  };
  $('download-final').hidden = !canEdit;
  $('download-final').onclick = () => download(true);

  // ---- версии ----
  $('save-version').hidden = !canEdit;
  $('save-version').onclick = async () => {
    $('save-version').disabled = true;
    try {
      await api(`/api/documents/${id}/versions`, { method: 'POST', body: {} });
      await renderVersions();
      setStatus('Версия сохранена.');
    } catch (error) {
      setStatus(`Не удалось сохранить версию: ${error.message}`);
    } finally {
      $('save-version').disabled = false;
    }
  };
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
        await api(`/api/documents/${id}/${member.agent ? 'agent' : `members/${member.id}`}`, { method: 'DELETE' });
        await renderMembers();
      } catch (error) {
        $('panel-error').textContent = error.message;
      }
    };
    const rows = fresh.members.map((member) =>
      element('li', {}, avatar(member), element('span', { class: 'member-name', text: member.agent ? `${member.name} (ИИ)` : member.name }),
        element('span', { class: 'pill', 'data-role': member.role, text: ROLE_NAMES[member.role] }),
        manage && (member.agent || (fresh.myRole === 'owner' && member.id !== me.id)) ?
          element('button', { class: 'link danger', 'aria-label': `Убрать доступ: ${member.name}`, onclick: drop(member) }, 'Убрать') : null));
    if (manage && !fresh.members.some((member) => member.agent)) {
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
