// Общая для браузера и сервера операция. Обычный replace разбивает фразу
// на слова. Используем его только для расчёта позиций в текущей редакции.
export function proposeChange(editor, {target, original, text, insert = false, revision}) {
  prepareChange(editor, {target, original, text, insert, revision})();
}

// Проверяем все диапазоны до первой записи. Вносим с конца, чтобы позиции не смещались.
export function prepareChange(editor, {target, original, text, insert = false, revision}) {
  const {doc} = editor.state;
  const preview = editor.doc.replace({target, text}, {dryRun: true, changeMode: 'tracked', expectedRevision: revision});
  const range = preview?.resolution?.range;
  if (!preview?.success || !range || editor.state.doc !== doc ||
      doc.textBetween(range.from, range.to, '\n', '\uFFFC') !== original) {
    throw new Error('Не удалось подтвердить точный текст. Обновите документ и сверьте фрагмент.');
  }
  const from = insert ? range.to : range.from;
  const to = range.to;
  // У соседних фрагментов одного абзаца могут быть разные стили и w:r.
  if (target.start.blockId !== target.end.blockId || /[\r\n]/u.test(text)) {
    throw new Error('Для единой правки выберите текст в одном абзаце.');
  }
  if (doc.textBetween(from, to) === text) throw new Error('Текст не изменился.');
  // Не объединяем чужую незавершённую правку с предложением агента.
  let conflict = false;
  doc.nodesBetween(from, to, node => {
    if (node.isInline && ((!node.isText && node.type.name !== 'run') ||
        node.marks.some(mark => mark.type.name.startsWith('track')))) conflict = true;
  });
  if (conflict) throw new Error('Фрагмент содержит правку или объект. Сверьте его вручную.');
  return () => {
    if (!editor.commands.insertTrackedChange({from, to, text})) throw new Error('Не удалось внести единую правку.');
  };
}

// SuperDoc помечает и служебную карточку правки, и настоящий комментарий
// на ней признаком trackedChange. У комментария есть собственный диапазон.
export function isDiscussion(item) {
  return !item.trackedChange || Boolean(item.target || item.parentCommentId);
}

// Снимаем только предложения, ещё открытые в момент выгрузки.
// Даже при ошибке редактора общая комната остаётся нетронутой.
export async function exportAgreed(bytes, Editor) {
  const copy = await Editor.open(bytes, {isHeadless: true, documentMode: 'editing', telemetry: {enabled: false}});
  try {
    const changes = copy.doc.trackChanges;
    const pending = () => changes.list({in: 'all', limit: 1}).total;
    if (pending()) {
      changes.decide({decision: 'reject', target: {kind: 'all', story: 'all'}}, {changeMode: 'direct'});
      if (pending()) throw new Error('В копии остались несогласованные изменения. Скачайте документ с разметкой.');
    }
    return await copy.exportDocx({isFinalDoc: true, commentsType: 'clean', comments: []});
  } finally { copy.destroy(); }
}

// Только смежные абзацы одного контейнера. Перенос в тексте обозначает
// границу абзаца, поэтому нельзя потерять границы ячеек или нумерацию.
export function matchParagraphs(editor, quote, {blockId, start, clause} = {}) {
  const lines = quote.split(/\r?\n/u);
  if (lines.length > 200 || lines.some(line => !line.trim())) throw new Error('Выберите до 200 непустых абзацев.');
  const prefix = clause && new RegExp('^' + String(clause).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + '[.)]?\\s+', 'u');
  const matches = [];
  editor.state.doc.descendants((node, pos, parent, index) => {
    if (node.type.name !== 'paragraph' || index + lines.length > parent.childCount) return;
    if (blockId && ![node.attrs.paraId, node.attrs.sdBlockId].includes(blockId)) return;
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
      const current = parent.child(index + i);
      if (current.type.name !== 'paragraph') return;
      const full = current.textContent;
      const offset = full.length - lines[i].length;
      const marker = i === 0 && prefix ? prefix.exec(full) : null;
      if (i === 0 && prefix && !marker) return;
      if (offset !== 0 && offset !== marker?.[0].length) return;
      if (!full.endsWith(lines[i]) || (i === 0 && start !== undefined && start !== offset)) return;
      const id = current.attrs.paraId || current.attrs.sdBlockId;
      if (!id) return;
      blocks.push({id, original: lines[i], full, offset});
    }
    matches.push(blocks);
  });
  if (matches.length !== 1) throw new Error('Уточните начало и точный текст смежных абзацев.');
  return matches[0].map(({id, original, full, offset}) => {
    const {items, total} = editor.doc.query.match({select: {type: 'text', pattern: original, mode: 'contains', caseSensitive: true},
      within: {kind: 'block', nodeType: 'paragraph', nodeId: id}, limit: 2});
    const target = items[0]?.target;
    if (total !== 1 || target?.start.blockId !== id || target.start.offset !== offset) throw new Error('Абзац изменился. Сверьте его текст.');
    return {target, original, full};
  });
}

export function prepareParagraphs(editor, blocks, text) {
  const lines = text.split(/\r?\n/u);
  if (blocks.length !== lines.length) throw new Error('Сохраните число абзацев, чтобы не нарушить структуру пункта.');
  const edits = blocks.map((block, i) => ({...block, text: lines[i]})).filter(b => b.original !== b.text);
  if (!edits.length) throw new Error('Текст не изменился.');
  return edits.map(edit => prepareChange(editor, edit)).reverse();
}
