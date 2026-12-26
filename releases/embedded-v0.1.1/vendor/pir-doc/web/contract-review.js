import {proposeChange, matchParagraphs, prepareParagraphs} from '../server/changes.mjs';

// Ссылка из заключения живёт в текущей вкладке. Текст замечания читается
// тем же защищённым маршрутом, которым пользуется экран проверки.
const contractsApi = '/paralegal-plugins/contracts/api/reports/';
const docRef = id => 'paralegal-document-report:' + id;

function isSource(report, document, runId) {
  const sha = report.input?.sha256;
  return Boolean(sha && report.reviewKey && report.reviewKey === document.reviewKey &&
    (sha === document.source?.sha256 || document.reviewSnapshots?.some(item => item.runId === runId && item.sha256 === sha)));
}

async function loadReport(ref) {
  const query = ref.workspace ? '?workspace=' + encodeURIComponent(ref.workspace) : '';
  const response = await fetch(contractsApi + encodeURIComponent(ref.runId) + query);
  return response.ok ? response.json() : null;
}

async function restoreReport(document) {
  if (!document.reviewRunId && !document.reviewSnapshots?.length) return null;
  const response = await fetch('/paralegal-plugins/contracts/api/state');
  if (!response.ok) return null;
  const {workspace} = await response.json();
  const runIds = [...new Set([...(document.reviewSnapshots ?? []).slice(-3).reverse().map(item => item.runId), document.reviewRunId].filter(Boolean))];
  for (const runId of runIds) {
    for (const root of workspace?.roots ?? []) {
      const ref = {runId, workspace: root, documentId: document.id, expiresAt: Date.now() + 60 * 60 * 1000};
      const report = await loadReport(ref);
      if (report && isSource(report, document, runId)) return {ref, finding: null, sourceSha: report.input.sha256};
    }
  }
  return null;
}

export async function readContractReview(reviewId, document) {
  const key = reviewId ? 'paralegal-document-review:' + reviewId : docRef(document.id);
  const ref = JSON.parse(sessionStorage.getItem(key) || 'null');
  if (!reviewId && (!ref || ref.expiresAt < Date.now())) return restoreReport(document);
  if (!ref || ref.expiresAt < Date.now() || ref.documentId !== document.id) throw new Error('Откройте замечание из заключения ещё раз.');
  const report = await loadReport(ref);
  if (!report) throw new Error('Заключение недоступно.');
  const finding = reviewId ? report.ruleSection?.items?.find(item => item.id === ref.findingId) : null;
  if ((reviewId && !finding) || !isSource(report, document, ref.runId)) {
    throw new Error('Замечание не относится к этой версии договора.');
  }
  sessionStorage.setItem(docRef(document.id), JSON.stringify({...ref, findingId: null}));
  return {ref, finding, sourceSha: report.input.sha256};
}

const normalize = text => String(text ?? '').replace(/\s+/gu, ' ').trim();

export function clauseParagraphs(editor, clause) {
  const paragraphs = [];
  const escaped = clause?.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const prefix = escaped && new RegExp('^' + escaped + '[.)]?\\s+', 'u');
  editor.state.doc.descendants(node => {
    if (!node.isTextblock) return;
    const text = normalize(node.textContent);
    if (prefix && !prefix.test(text)) return;
    const ids = [node.attrs.paraId, node.attrs.sdBlockId].filter(Boolean);
    if (ids.length) paragraphs.push({ids, text: prefix ? text.replace(prefix, '') : text});
  });
  return paragraphs;
}

export function findConfirmedQuote(editor, quote, clause, {partial = false} = {}) {
  if (quote.includes('\n') && !partial) {
    const blocks = matchParagraphs(editor, quote, {clause});
    return {item: blocks[0], blocks};
  }
  const paragraphs = clauseParagraphs(editor, clause);
  const comparable = normalize(quote);
  const matching = paragraphs.filter(paragraph => partial ? paragraph.text.includes(comparable) : paragraph.text === comparable);
  if (!matching.length) throw new Error('Текст проверенного пункта изменился. Сверьте его перед внесением правки.');
  if (matching.length !== 1) throw new Error('Подходящих пунктов несколько. Сверьте нужный пункт вручную.');

  const select = {type: 'text', pattern: quote, mode: 'contains', caseSensitive: true};
  const within = {kind: 'block', nodeType: 'paragraph', nodeId: matching[0].ids[0]};
  const result = editor.doc.query.match({select, within, limit: 2});
  const item = result.items[0];
  if (result.total !== 1 || !item?.target || !matching[0].ids.includes(item.target.start.blockId)) {
    throw new Error('Не удалось подтвердить точный диапазон правки. Сверьте пункт вручную.');
  }
  return {item, revision: result.evaluatedRevision};
}

export function listTrackedChanges(api, scope = 'all') {
  const changes = [];
  let offset = 0;
  for (;;) {
    const {items, total} = api.trackChanges.list({limit: 100, offset, in: scope});
    changes.push(...items);
    offset += items.length;
    if (!items.length || offset >= total) return changes;
  }
}

const bodyStory = {kind: 'story', storyType: 'body'};
const trackedIds = api => new Set(listTrackedChanges(api, bodyStory).map(item => item.id));

function blockText(editor, id) {
  const blocks = clauseParagraphs(editor, null).filter(paragraph => paragraph.ids.includes(id));
  return blocks.length === 1 ? blocks[0].text : null;
}

// Общее решение для замечания из заключения и вручную собранной группы.
// Один шаг отмены даже при разных авторах и разных абзацах.
function transactWithUndo(undoManager, origin, change) {
  undoManager?.stopCapturing();
  const depth = undoManager?.undoStack.length;
  try {
    if (undoManager && origin) undoManager.doc.transact(change, origin);
    else change();
  } catch (error) {
    if (undoManager && undoManager.undoStack.length > depth) undoManager.undo();
    throw error;
  } finally { undoManager?.stopCapturing(); }
}

export function decideTogether(editor, ids, decision, undoManager, origin) {
  const available = trackedIds(editor.doc);
  if (!ids.length || ids.some(id => !available.has(id))) {
    throw new Error('Состав правок изменился. Откройте список заново.');
  }
  const decide = () => {
    for (const id of ids) {
      const result = editor.doc.trackChanges.decide({decision, target: {kind: 'id', id}});
      if (!(result?.receipt?.success ?? result?.success)) throw new Error('Не удалось обработать все фрагменты правки. Сверьте пункт договора.');
    }
  };
  if (ids.length > 1 && (!undoManager || !origin)) throw new Error('Групповые решения требуют синхронизации документа.');
  transactWithUndo(undoManager, origin, decide);
}

const statusText = {
  pending: 'Правка ожидает решения.',
  accepted: 'Правка принята.',
  rejected: 'Правка отклонена.',
  mixed: 'Правка внесена частично или изменена. Сверьте пункт договора.',
};

// Связь живёт в комнате. После работы со штатными кнопками SuperDoc проверяем
// все фрагменты правки и текст абзаца, прежде чем передать решение в заключение.
export function watchReviewLinks(documentId, editor, canEdit, api, versions, undoManager, transactionOrigin) {
  const path = '/api/documents/' + documentId + '/review-links';
  let links = [];
  let syncing = false;
  let retry;
  const restored = new Map();
  const listeners = new Set();
  const publish = () => listeners.forEach(listener => listener(links));
  const sameFinding = (a, b) => a.runId === b.runId && a.findingId === b.findingId;
  const keyOf = link => JSON.stringify([link.runId, link.findingId]);
  function recordStatus(link, status) {
    return save({runId: link.runId, findingId: link.findingId, status, revision: link.revision ?? 0});
  }
  async function save(change) {
    const link = await api(path, {method: 'POST', body: change});
    links = [...links.filter(item => !sameFinding(item, link)), link];
    publish();
    return link;
  }
  async function refresh() {
    if (syncing) return;
    syncing = true;
    try {
      links = await api(path);
      if (retry && links.some(item => sameFinding(item, retry))) retry = undefined;
      if (retry) {
        try { await save(retry); retry = undefined; }
        catch { /* Параллельно сервер восстанавливает запись из комнаты. */ }
      }
      for (const link of links) {
        if (link.createdBy === versions.userId && versions.journal.has(link.claim)) versions.journal.delete(link.claim);
      }
      if (canEdit && (restored.size || links.some(item => item.status === 'pending'))) {
        const ids = trackedIds(editor.doc);
        for (const link of links) {
          const key = keyOf(link);
          const undo = restored.get(key);
          const hasChanges = link.ids.some(id => ids.has(id));
          // Отмена решения начинается только с локального Undo. В соседнем
          // окне старые фрагменты могут ещё быть видны из-за задержки синхронизации.
          if (undo) {
            const revision = link.revision ?? 0;
            if (hasChanges && link.status !== 'pending' && (revision === undo.revision ||
                (undo.wasPending && revision === undo.revision + 1))) {
              await recordStatus(link, 'undo');
            }
            if (restored.get(key) === undo) restored.delete(key);
          }
          if (link.status !== 'pending' || !versions.includes(link.version) || hasChanges) continue;
          const values = (link.blockIds || [link.blockId]).map(id => blockText(editor, id));
          const text = values.includes(null) ? null : values.join('\n');
          const status = text === link.after ? 'accepted' : text === link.before ? 'rejected' : 'mixed';
          await recordStatus(link, status);
        }
      }
      publish();
    } finally { syncing = false; }
  }
  const reconcile = () => refresh().catch(() => {});
  let beforeUndo = new Set();
  const captureUndo = transaction => {
    if (transaction.origin === undoManager && undoManager.undoing) beforeUndo = trackedIds(editor.doc);
  };
  const onUndo = ({type}) => {
    if (type !== 'undo') return;
    const previous = beforeUndo;
    queueMicrotask(() => {
      const current = trackedIds(editor.doc);
      for (const link of links) {
        if (link.ids.some(id => current.has(id) && !previous.has(id))) {
          restored.set(keyOf(link), {revision: link.revision ?? 0, wasPending: link.status === 'pending'});
        }
      }
      void reconcile();
    });
  };
  if (canEdit && undoManager) {
    undoManager.doc.on('beforeTransaction', captureUndo);
    undoManager.on('stack-item-popped', onUndo);
  }
  const interval = setInterval(reconcile, 4000);
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    clearInterval(interval);
    if (canEdit && undoManager) {
      undoManager.doc.off('beforeTransaction', captureUndo);
      undoManager.off('stack-item-popped', onUndo);
    }
  });
  return {
    reconcile,
    subscribe(listener) { listeners.add(listener); publish(); },
    lock: (ref, sourceSha) => api(path, {method: 'POST', body: {runId: ref.runId, findingId: ref.findingId, sourceSha, status: 'reserve'}}),
    release: (ref, claim) => api(path, {method: 'POST', body: {runId: ref.runId, findingId: ref.findingId, claim, status: 'release'}}),
    // Данные восстановления и текст отправляются одним обновлением Yjs.
    apply(edit) {
      transactWithUndo(undoManager, transactionOrigin, () => {
        const link = edit();
        if (!link.ids.length || link.ids.length > 200 || link.before === link.after ||
            link.before.length > 32000 || link.after.length > 32000) throw new Error('Не удалось однозначно определить правку. Сверьте пункт.');
        retry = {...link, version: versions.current(), journaled: true};
        versions.journal.set(link.claim, retry);
        if (link.ids.length > 1) versions.groups.set(link.ids[0], link.ids);
      });
      return save(retry).then(link => {
        versions.journal.delete(link.claim);
        retry = undefined;
        return link;
      });
    },
    async decide(link, decision) {
      decideTogether(editor, link.ids, decision, undoManager, transactionOrigin);
      await refresh();
    },
  };
}

export function mountContractReview({superdoc, context, links, mode, switchMode, canSuggest, canEdit, view, open, onChange}) {
  const {finding, ref, sourceSha} = context;
  const {panel, heading, suggestion, go, apply, accept, reject, status, editor} = view;
  panel.hidden = false;
  heading.textContent = [finding.location?.label, finding.ruleTitle].filter(Boolean).join(' · ');
  suggestion.textContent = finding.suggestion || '';
  suggestion.hidden = !finding.suggestion;
  const show = message => { status.textContent = message; };
  const activeEditor = superdoc.activeEditor;
  const api = activeEditor?.doc;
  if (!api) { show('Редактор не готов. Откройте замечание ещё раз.'); return; }
  const quote = String(finding.quote || '');
  const partial = quote.startsWith('…') || quote.endsWith('…');
  const searchable = quote.replace(/^…|…$/gu, '');
  const insert = !quote && finding.status === 'отсутствует' && Boolean(finding.suggestion);
  let busy = false;
  let done = false;
  let cursorChosen = false;
  let boundBlock;
  let linked;

  function match() {
    return findConfirmedQuote(activeEditor, searchable, finding.location?.clause, {partial});
  }
  async function goToQuote() {
    if (linked) {
      await superdoc.navigateTo({kind: 'block', nodeId: linked.blockId}).catch(() => {});
      return;
    }
    try {
      const {item} = match();
      const nodeId = item.address?.nodeId ?? item.target.start.blockId;
      if (!await superdoc.navigateTo({kind: 'block', nodeId})) throw new Error('Пункт не виден в текущей редакции.');
      boundBlock = item.target.start.blockId;
      if (!partial && canSuggest && finding.suggestion && !done) apply.disabled = false;
      if (!done && !linked) show(!canSuggest ? 'Доступ только для чтения.' :
        partial ? 'Заключение содержит выдержку из пункта. Текст можно изменить в режиме правок вручную.' : '');
    } catch (error) {
      apply.disabled = true;
      if (!linked) show(error.message);
      if (finding.location?.clause) {
        const paragraphs = clauseParagraphs(activeEditor, finding.location.clause);
        if (paragraphs.length === 1) await superdoc.navigateTo({kind: 'block', nodeId: paragraphs[0].ids[0]}).catch(() => {});
      }
    }
  }

  go.hidden = !searchable;
  apply.hidden = !canSuggest || !finding.suggestion || partial || (!searchable && !insert);
  go.onclick = () => void goToQuote();
  if (searchable) void goToQuote();
  else if (insert && canSuggest) {
    show('Поставьте курсор в место вставки в договоре.');
    apply.textContent = 'Вставить как правку';
    const choose = () => {
      cursorChosen = true;
      if (!done) apply.disabled = false;
    };
    editor.addEventListener('pointerup', choose);
    editor.addEventListener('keyup', choose);
  } else show('Привязка к пункту в заключении отсутствует.');

  links.subscribe(items => {
    linked = items.find(item => item.runId === ref.runId && item.findingId === ref.findingId);
    if (!linked) return;
    apply.hidden = true;
    go.hidden = false;
    accept.hidden = reject.hidden = linked.status !== 'pending' || !canEdit;
    show(statusText[linked.status]);
  });
  for (const [button, decision] of [[accept, 'accept'], [reject, 'reject']]) {
    button.onclick = async () => {
      if (busy || linked?.status !== 'pending') return;
      busy = accept.disabled = reject.disabled = true;
      try { await links.decide(linked, decision); onChange(); }
      catch (error) { show(error.message); }
      finally { busy = accept.disabled = reject.disabled = false; }
    };
  }
  apply.addEventListener('mousedown', event => event.preventDefault());
  apply.onclick = async () => {
    if (busy || done || apply.disabled || apply.hidden) return;
    busy = true;
    apply.disabled = true;
    let claim;
    try {
      ({claim} = await links.lock(ref, sourceSha));
      mode.value = 'suggesting';
      switchMode();
      const pending = links.apply(() => {
        let before;
        let after;
        let blockId;
        let blockIds;
        const existing = trackedIds(api);
        if (insert) {
          const caret = api.selection.current({});
          const segment = caret.target?.segments?.[0];
          if (!cursorChosen || !caret.empty || !segment) throw new Error('Поставьте курсор в текст договора без выделения.');
          const point = {kind: 'text', blockId: segment.blockId, offset: segment.range.start};
          const {$from} = activeEditor.state.selection;
          const left = $from.parent.textBetween(0, $from.parentOffset);
          const right = $from.parent.textBetween($from.parentOffset, $from.parent.content.size);
          blockId = point.blockId;
          before = blockText(activeEditor, blockId);
          if (before === null || before !== normalize(left + right)) throw new Error('Поставьте курсор в текстовый абзац договора.');
          after = normalize(left + finding.suggestion + right);
          const target = {kind: 'selection', start: point, end: point, story: caret.target?.story};
          const result = api.insert({target, value: finding.suggestion}, {changeMode: 'tracked'});
          if (!(result?.receipt?.success ?? result?.success)) throw new Error('Редактор не внёс правку. Сверьте текущий текст договора.');
        } else {
          const {item, revision, blocks} = match();
          if (item.target.start.blockId !== boundBlock) throw new Error('Пункт переместился. Откройте замечание ещё раз.');
          blockId = boundBlock;
          if (blocks) {
            const actions = prepareParagraphs(activeEditor, blocks, finding.suggestion);
            blockIds = blocks.map(block => block.target.start.blockId);
            before = blocks.map(b => normalize(b.full)).join('\n');
            after = (blocks[0].full.slice(0, item.target.start.offset) + finding.suggestion)
              .split(/\r?\n/u).map(normalize).join('\n');
            for (const action of actions) action();
          } else {
            before = blockText(activeEditor, blockId);
            if (before === null || !before.includes(normalize(searchable))) throw new Error('Не удалось подтвердить абзац договора.');
            after = normalize(before.replace(normalize(searchable), () => finding.suggestion));
            proposeChange(activeEditor, {target: item.target, original: searchable, text: finding.suggestion, revision});
          }
        }
        const ids = [...trackedIds(api)].filter(id => !existing.has(id));
        return {runId: ref.runId, findingId: ref.findingId, sourceSha, blockId, ...(blockIds && {blockIds}), ids, before, after, claim, status: 'pending'};
      });
      done = true;
      apply.textContent = 'Правка внесена';
      await pending;
      onChange();
    } catch (error) {
      if (!linked) show(done ? 'Правка внесена. Проверяем связь с заключением…' : error.message);
      apply.disabled = done || !insert;
    } finally {
      if (claim && !done) void links.release(ref, claim).catch(() => {});
      busy = false;
    }
  };
  if (open && canSuggest) {
    mode.value = 'suggesting';
    switchMode();
  }
}

export function bindContractRecheck({superdoc, documentId, context, button, resultLink, show, api}) {
  const {ref} = context;
  const query = ref.workspace ? '?workspace=' + encodeURIComponent(ref.workspace) : '';
  let result;
  button.hidden = false;
  button.onclick = async () => {
    button.disabled = true;
    resultLink.hidden = true;
    try {
      if (!result) {
        const editor = superdoc.activeEditor;
        const state = editor.state.doc;
        if (editor.doc.trackChanges.list({limit: 1, in: 'all'}).total) {
          throw new Error('Примите или отклоните оставшиеся правки, чтобы проверить согласованный текст.');
        }
        show('Готовим снимок договора…');
        const snapshot = await superdoc.export({triggerDownload: false, isFinalDoc: true, commentsType: 'clean'});
        if (state !== editor.state.doc || editor.doc.trackChanges.list({limit: 1, in: 'all'}).total) {
          throw new Error('Снимок обновился во время выгрузки. Запустите проверку ещё раз.');
        }
        if (snapshot.size > 38 * 1024 * 1024) throw new Error('Для проверки нужен DOCX размером до 38 МБ.');
        show('Проверяем текущую версию по тем же правилам…');
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(new Error('Не удалось прочитать снимок договора.'));
          reader.readAsDataURL(snapshot);
        });
        const response = await fetch(contractsApi + encodeURIComponent(ref.runId) + '/recheck' + query, {
          method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({document_base64: data}),
        });
        const payload = await response.json();
        if (!response.ok || !payload.runId) throw new Error(payload.error || 'Не удалось проверить договор.');
        result = {runId: payload.runId, sha256: payload.inputSha256};
      }
      await api('/api/documents/' + documentId + '/review-snapshots', {method: 'POST', body: result});
      const reportId = result.runId;
      result = null;
      resultLink.hidden = false;
      resultLink.onclick = () => window.parent.postMessage({
        type: 'paralegal:open-contract-report', runId: reportId, workspace: ref.workspace,
      }, location.origin);
      show('Повторная проверка завершена.');
    } catch (error) { show(error.message); }
    finally { button.disabled = false; }
  };
}
